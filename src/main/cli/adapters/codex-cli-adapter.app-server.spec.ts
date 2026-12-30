import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';

const listBrowserApprovalRequestsMock = vi.hoisted(() => vi.fn(() => []));

// Keep all real exports; only stub the process-tree killer so idle-timeout
// tests don't signal real PIDs.
vi.mock('./codex/app-server-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./codex/app-server-client')>();
  return { ...actual, terminateProcessTree: vi.fn() };
});

vi.mock('../../browser-gateway/browser-approval-store', () => ({
  getBrowserApprovalStore: () => ({
    listRequests: listBrowserApprovalRequestsMock,
  }),
}));

vi.mock('../../core/config/settings-manager', () => ({
  getSettingsManager: () => ({ getAll: () => ({}) }),
}));

import { CodexCliAdapter } from './codex-cli-adapter';
import * as codexCliAdapterModule from './codex-cli-adapter';
import { CodexHomeManager } from './codex/codex-home-manager';
import { CodexContextRecoveryPausedError } from './codex/context-cost-controller';
import type {
  CodexContextDiagnosticRecord,
  CodexContextDiagnosticSink,
} from './codex/context-pressure-diagnostics';
import { createMockProcess } from './codex-cli-adapter.test-helpers';
import { getLogger } from '../../logging/logger';
import { errorMessageText } from '../../util/error-utils';
import type { OutputMessage } from '../../../shared/types/instance.types';
import type { CliAdapter } from './adapter-factory';
import { isStatelessExecAdapter } from '../../instance/instance-communication-adapter-helpers';
import { detectErrorProviderLimit } from '../../instance/instance-provider-limit-detection';
import { createLoopInvocationCapture } from '../../orchestration/loop-invoker-capture';
import { attachInvocationActivity } from '../../orchestration/loop-invocation-activity';

// These tests drive the adapter through real PassThrough streams and real
// `setTimeout`-scheduled process output rather than fake timers, so the default
// 5s per-test timeout is borderline on slower/loaded hosts (notably Windows).
// A modest bump gives the event-loop coordination headroom without dragging the
// suite long enough to trip vitest's worker-RPC heartbeat — assertions are
// unchanged, only the deadline is relaxed.
vi.setConfig({ testTimeout: 15_000, hookTimeout: 15_000 });

const originalContextDiagnosticsFlag = process.env['AIO_CODEX_CONTEXT_DIAGNOSTICS'];

function restoreContextDiagnosticsFlag(): void {
  if (originalContextDiagnosticsFlag === undefined) {
    delete process.env['AIO_CODEX_CONTEXT_DIAGNOSTICS'];
  } else {
    process.env['AIO_CODEX_CONTEXT_DIAGNOSTICS'] = originalContextDiagnosticsFlag;
  }
}

type SyntheticNotification = { method: string; params: Record<string, unknown> };
type SyntheticNotificationHost = {
  notificationHandler: ((notification: SyntheticNotification) => void) | null;
};

function subscribeSyntheticNotification(
  this: SyntheticNotificationHost,
  handler: (notification: SyntheticNotification) => void,
): () => void {
  const previous = this.notificationHandler;
  const combined = (notification: SyntheticNotification): void => {
    previous?.(notification);
    handler(notification);
  };
  this.notificationHandler = combined;
  return () => {
    if (this.notificationHandler === combined) this.notificationHandler = previous;
  };
}

interface SyntheticTurnClient extends SyntheticNotificationHost {
  exitPromise: Promise<void>;
  request: Mock<
    (method: string, params?: Record<string, unknown>) => Promise<{ turn: { id: string; status: string } }>
  >;
  setNotificationHandler(handler: SyntheticTurnClient['notificationHandler']): void;
  subscribeNotifications: typeof subscribeSyntheticNotification;
}

function createSyntheticTurnClient(notifications: SyntheticNotification[]): SyntheticTurnClient {
  const client: SyntheticTurnClient = {
    notificationHandler: null,
    exitPromise: new Promise<void>(() => {
      // Intentionally pending for the lifetime of the synthetic turn.
    }),
    request: vi.fn(async (method: string) => {
      if (method === 'thread/inject_items') return { turn: { id: 'n/a', status: 'n/a' } };
      if (method !== 'turn/start') throw new Error(`Unexpected synthetic RPC: ${method}`);
      for (const notification of notifications) {
        client.notificationHandler?.(notification);
      }
      return { turn: { id: 'turn-1', status: 'inProgress' } };
    }),
    setNotificationHandler(handler: typeof client.notificationHandler): void {
      this.notificationHandler = handler;
    },
    subscribeNotifications: subscribeSyntheticNotification,
  };
  return client;
}

async function runCompleteSyntheticTurn(adapter: CodexCliAdapter) {
  const notifications = [
    {
      method: 'turn/started',
      params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
    },
    {
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        item: { id: 'command-1', type: 'commandExecution', command: 'synthetic-command', aggregatedOutput: 'ok', exitCode: 0 },
      },
    },
    {
      method: 'thread/tokenUsage/updated',
      params: {
        threadId: 'thread-1',
        tokenUsage: {
          last: { totalTokens: 120, inputTokens: 100, cachedInputTokens: 80, outputTokens: 20, reasoningOutputTokens: 4 },
          total: { totalTokens: 500, inputTokens: 450, cachedInputTokens: 300, outputTokens: 50, reasoningOutputTokens: 10 },
          modelContextWindow: 1_000,
        },
      },
    },
    {
      method: 'item/completed',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        item: { id: 'message-1', type: 'agentMessage', phase: 'final_answer', text: 'Synthetic assistant response' },
      },
    },
    {
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        turn: {
          id: 'turn-1',
          status: 'completed',
          usage: { input_tokens: 100, output_tokens: 20 },
        },
      },
    },
  ];
  const client = createSyntheticTurnClient(notifications);
  const outputs: Array<{ content: string; type: string }> = [];
  const contexts: Array<{ total: number; used: number }> = [];
  const completions: Array<{ content: string }> = [];
  adapter.on('output', (output: { content: string; type: string }) => outputs.push(output));
  adapter.on('context', (context: { total: number; used: number }) => contexts.push(context));
  adapter.on('complete', (response: { content: string }) => completions.push(response));
  (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
  (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

  await (adapter as unknown as {
    appServerSendMessageInner(message: string): Promise<void>;
  }).appServerSendMessageInner('Synthetic user message');

  return { completions, contexts, outputs };
}

describe('CodexCliAdapter', () => {
  afterEach(() => {
    restoreContextDiagnosticsFlag();
    listBrowserApprovalRequestsMock.mockReset();
    listBrowserApprovalRequestsMock.mockReturnValue([]);
    vi.restoreAllMocks();
  });

  // ─── New tests for app-server hardening (Phase 2/3) ────────────────

  it('initializes once and returns two responses from the same native app-server thread', async () => {
    let turn = 0;
    const client = createSyntheticTurnClient([]);
    client.request.mockImplementation(async (method: string) => {
      if (method !== 'turn/start') throw new Error(`Unexpected synthetic RPC: ${method}`);
      turn += 1;
      const turnId = `turn-${turn}`;
      client.notificationHandler?.({
        method: 'turn/started',
        params: { threadId: 'stable-thread', turn: { id: turnId } },
      });
      client.notificationHandler?.({
        method: 'item/completed',
        params: {
          threadId: 'stable-thread',
          turnId,
          item: {
            id: `message-${turn}`,
            type: 'agentMessage',
            phase: 'final_answer',
            text: `response ${turn}`,
          },
        },
      });
      client.notificationHandler?.({
        method: 'turn/completed',
        params: {
          threadId: 'stable-thread',
          turn: {
            id: turnId,
            status: 'completed',
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        },
      });
      return { turn: { id: turnId, status: 'inProgress' } };
    });
    const adapter = new CodexCliAdapter();
    const initializeRuntime = vi.spyOn(
      adapter as unknown as { initializeRequestRuntime(): Promise<void> },
      'initializeRequestRuntime',
    ).mockImplementation(async () => {
      const internals = adapter as unknown as {
        appServerClient: typeof client;
        appServerThreadId: string;
        isSpawned: boolean;
        useAppServer: boolean;
      };
      internals.appServerClient = client;
      internals.appServerThreadId = 'stable-thread';
      internals.isSpawned = true;
      internals.useAppServer = true;
    });
    const recoveryWarning = vi.spyOn(getLogger('CodexCliAdapter'), 'warn');

    const first = await adapter.requestResponse({ role: 'user', content: 'first' });
    const second = await adapter.requestResponse({ role: 'user', content: 'second' });

    expect(initializeRuntime).toHaveBeenCalledTimes(1);
    expect(first.content).toBe('response 1');
    expect(second.content).toBe('response 2');
    expect(client.request).toHaveBeenCalledTimes(2);
    expect(adapter.getRuntimeSnapshot().nativeThreadId).toBe('stable-thread');
    expect(recoveryWarning.mock.calls.flat().join(' ')).not.toMatch(/thread became unavailable|stale/i);
  });

  it('keeps the turn open across an async user-input question until Codex completes it', async () => {
    const client = createSyntheticTurnClient([]);
    const question = 'Keep Keychain writes blocked?\n- Yes\n- No';
    client.request.mockImplementation(async (method: string) => {
      if (method !== 'turn/start') throw new Error(`Unexpected synthetic RPC: ${method}`);
      client.notificationHandler?.({
        method: 'turn/started',
        params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
      });
      client.notificationHandler?.({
        method: 'item/agentMessage/delta',
        params: { threadId: 'thread-1', turnId: 'turn-1', itemId: 'call_q1', delta: 'Keep Keychain writes' },
      });
      // request_user_input_async: tagged final_answer, but Codex keeps working.
      client.notificationHandler?.({
        method: 'item/completed',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          item: {
            id: 'call_q1',
            type: 'agentMessage',
            phase: 'final_answer',
            delivery: 'async',
            text: question,
            questions: [{ title: 'Keep Keychain writes blocked?', options: ['Yes', 'No'] }],
          },
        },
      });
      // Resume well past the 250 ms inferred-completion window.
      setTimeout(() => {
        client.notificationHandler?.({
          method: 'item/completed',
          params: {
            threadId: 'thread-1',
            turnId: 'turn-1',
            item: { id: 'message-1', type: 'agentMessage', phase: 'final_answer', text: 'Review finished' },
          },
        });
        client.notificationHandler?.({
          method: 'turn/completed',
          params: {
            threadId: 'thread-1',
            turn: { id: 'turn-1', status: 'completed', usage: { input_tokens: 1, output_tokens: 1 } },
          },
        });
      }, 400);
      return { turn: { id: 'turn-1', status: 'inProgress' } };
    });
    const adapter = new CodexCliAdapter();
    const outputs: Array<{ id: string; content: string; metadata?: Record<string, unknown> }> = [];
    const completions: Array<{ content: string }> = [];
    adapter.on('output', (output: { id: string; content: string; metadata?: Record<string, unknown> }) => outputs.push(output));
    adapter.on('complete', (response: { content: string }) => completions.push(response));
    (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
    (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

    await (adapter as unknown as {
      appServerSendMessageInner(message: string): Promise<void>;
    }).appServerSendMessageInner('Run the review');

    expect(completions).toEqual([expect.objectContaining({ content: 'Review finished' })]);
    const questionOutput = outputs.find((output) => output.metadata?.['asyncUserInput'] === true);
    expect(questionOutput).toMatchObject({
      content: question,
      metadata: { turnId: 'turn-1', streaming: false, accumulatedContent: question },
    });
    // The shorter real answer must land in its own bubble, not the streamed question's.
    const streamedQuestionId = outputs.find((output) => output.content === 'Keep Keychain writes')?.id;
    expect(streamedQuestionId).toBeDefined();
    const finalOutput = outputs.at(-1);
    expect(finalOutput?.content).toBe('Review finished');
    expect(finalOutput?.id).not.toBe(streamedQuestionId);
  });

  it('keeps a plain turn open until Codex sends turn/completed, however long after the final answer', async () => {
    // LT-1084: Codex once took 1.8 s to send turn/completed after the final answer; the 250 ms
    // inferred completion showed the chat idle while the native turn was still open.
    const client = createSyntheticTurnClient([]);
    let nativeCompletedAt = 0;
    client.request.mockImplementation(async (method: string) => {
      if (method !== 'turn/start') throw new Error(`Unexpected synthetic RPC: ${method}`);
      client.notificationHandler?.({
        method: 'turn/started',
        params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
      });
      client.notificationHandler?.({
        method: 'item/completed',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          item: { id: 'message-1', type: 'agentMessage', phase: 'final_answer', text: 'TURN-1 done' },
        },
      });
      setTimeout(() => {
        nativeCompletedAt = Date.now();
        client.notificationHandler?.({
          method: 'turn/completed',
          params: {
            threadId: 'thread-1',
            turn: { id: 'turn-1', status: 'completed', usage: { input_tokens: 1, output_tokens: 1 } },
          },
        });
      }, 700);
      return { turn: { id: 'turn-1', status: 'inProgress' } };
    });
    const adapter = new CodexCliAdapter();
    const completions: Array<{ content: string; at: number }> = [];
    adapter.on('complete', (response: { content: string }) => completions.push({ content: response.content, at: Date.now() }));
    (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
    (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

    await (adapter as unknown as {
      appServerSendMessageInner(message: string): Promise<void>;
    }).appServerSendMessageInner('Say TURN-1');

    expect(completions).toHaveLength(1);
    expect(completions[0]?.content).toBe('TURN-1 done');
    expect(nativeCompletedAt).toBeGreaterThan(0);
    expect(completions[0]!.at).toBeGreaterThanOrEqual(nativeCompletedAt);
  });

  // LT-1249: Codex may answer a policy steer after its final answer. The steer
  // must stop the 250 ms inferred completion so that later message is published
  // and the adapter stays busy until the provider's own `turn/completed`.
  it('publishes the reply that follows a policy steer and completes only on turn/completed', async () => {
    const client = createSyntheticTurnClient([]);
    client.request.mockImplementation(async (method: string) => {
      if (method === 'thread/inject_items') return { turn: { id: 'n/a', status: 'n/a' } };
      if (method !== 'turn/start') throw new Error(`Unexpected synthetic RPC: ${method}`);
      const emit = (notificationMethod: string, params: Record<string, unknown>) =>
        client.notificationHandler?.({ method: notificationMethod, params });
      emit('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
      emit('item/completed', {
        threadId: 'thread-1',
        turnId: 'turn-1',
        item: { id: 'message-1', type: 'agentMessage', phase: 'final_answer', text: 'The list' },
      });
      // The steer lands inside the 250 ms window, Codex answers it well after.
      setTimeout(() => { void adapter.executeContextAction('steer-turn'); }, 50);
      setTimeout(() => {
        emit('item/completed', {
          threadId: 'thread-1',
          turnId: 'turn-1',
          item: { id: 'message-2', type: 'agentMessage', phase: 'final_answer', text: 'The list is complete.' },
        });
        emit('turn/completed', {
          threadId: 'thread-1',
          turn: { id: 'turn-1', status: 'completed', usage: { input_tokens: 1, output_tokens: 1 } },
        });
      }, 500);
      return { turn: { id: 'turn-1', status: 'inProgress' } };
    });
    const adapter = new CodexCliAdapter();
    const outputs: string[] = [];
    const completions: Array<{ content: string }> = [];
    const statuses: string[] = [];
    adapter.on('output', (output: { content: string }) => outputs.push(output.content));
    adapter.on('complete', (response: { content: string }) => completions.push(response));
    adapter.on('status', (status: string) => statuses.push(status));
    (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
    (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

    await (adapter as unknown as {
      appServerSendMessageInner(message: string): Promise<void>;
    }).appServerSendMessageInner('Write the list');

    expect(client.request.mock.calls.some(([method]) => method === 'thread/inject_items')).toBe(true);
    expect(outputs).toContain('The list is complete.');
    expect(completions).toEqual([expect.objectContaining({ content: 'The list is complete.' })]);
    expect(statuses).not.toContain('idle');
  });

  it('surfaces a subagent async question without ending the root turn', async () => {
    const client = createSyntheticTurnClient([]);
    client.request.mockImplementation(async (method: string) => {
      if (method !== 'turn/start') throw new Error(`Unexpected synthetic RPC: ${method}`);
      const emit = (notificationMethod: string, params: Record<string, unknown>) =>
        client.notificationHandler?.({ method: notificationMethod, params });
      emit('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1' } });
      emit('item/started', {
        threadId: 'thread-1',
        turnId: 'turn-1',
        item: { id: 'spawn-1', type: 'collabAgentToolCall', tool: 'spawn_agent', receiverThreadIds: ['child-1'] },
      });
      emit('item/completed', {
        threadId: 'thread-1',
        turnId: 'turn-1',
        item: { id: 'spawn-1', type: 'collabAgentToolCall', tool: 'spawn_agent', receiverThreadIds: ['child-1'] },
      });
      emit('item/completed', {
        threadId: 'child-1',
        item: {
          id: 'call_c1',
          type: 'agentMessage',
          phase: 'final_answer',
          delivery: 'async',
          text: 'Which branch?',
          questions: [{ title: 'Which branch?', options: ['main'] }],
        },
      });
      setTimeout(() => {
        emit('item/completed', {
          threadId: 'thread-1',
          turnId: 'turn-1',
          item: { id: 'message-1', type: 'agentMessage', phase: 'final_answer', text: 'Root finished' },
        });
        emit('turn/completed', {
          threadId: 'thread-1',
          turn: { id: 'turn-1', status: 'completed', usage: { input_tokens: 1, output_tokens: 1 } },
        });
      }, 400);
      return { turn: { id: 'turn-1', status: 'inProgress' } };
    });
    const adapter = new CodexCliAdapter();
    const outputs: Array<{ content: string; metadata?: Record<string, unknown> }> = [];
    const completions: Array<{ content: string }> = [];
    adapter.on('output', (output: { content: string; metadata?: Record<string, unknown> }) => outputs.push(output));
    adapter.on('complete', (response: { content: string }) => completions.push(response));
    (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
    (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

    await (adapter as unknown as {
      appServerSendMessageInner(message: string): Promise<void>;
    }).appServerSendMessageInner('Delegate the review');

    expect(completions).toEqual([expect.objectContaining({ content: 'Root finished' })]);
    expect(outputs).toContainEqual(expect.objectContaining({
      content: 'Question from subagent child-1:\n\nWhich branch?',
      metadata: expect.objectContaining({ asyncUserInput: true, subagentLabel: 'child-1' }),
    }));
  });

  it('ignores an async user-input question listed in turn/completed items when choosing the final answer', async () => {
    const asyncQuestion = {
      id: 'call_q1',
      type: 'agentMessage',
      phase: 'final_answer',
      delivery: 'async',
      text: 'Keep Keychain writes blocked?',
    };
    const finalAnswer = { id: 'message-1', type: 'agentMessage', phase: 'final_answer', text: 'Review finished' };
    const client = createSyntheticTurnClient([
      { method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } },
      { method: 'item/completed', params: { threadId: 'thread-1', turnId: 'turn-1', item: finalAnswer } },
      {
        method: 'turn/completed',
        params: {
          threadId: 'thread-1',
          turn: {
            id: 'turn-1',
            status: 'completed',
            // The question sits after the real answer in the canonical item list.
            items: [finalAnswer, asyncQuestion],
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        },
      },
    ]);
    const adapter = new CodexCliAdapter();
    const completions: Array<{ content: string }> = [];
    adapter.on('complete', (response: { content: string }) => completions.push(response));
    (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
    (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

    await (adapter as unknown as {
      appServerSendMessageInner(message: string): Promise<void>;
    }).appServerSendMessageInner('Run the review');

    expect(completions).toEqual([expect.objectContaining({ content: 'Review finished' })]);
  });

  it('serializes request/response turns and forwards attachments and metadata to the selected transport', async () => {
    const adapter = new CodexCliAdapter();
    const internals = adapter as unknown as {
      isSpawned: boolean;
      useAppServer: boolean;
      appServerClient: { request: ReturnType<typeof vi.fn> };
      sendInputImpl(
        message: string,
        attachments?: unknown[],
        metadata?: Record<string, unknown>,
      ): Promise<void>;
    };
    internals.isSpawned = true;
    internals.useAppServer = true;
    internals.appServerClient = { request: vi.fn() };
    vi.spyOn(
      adapter as unknown as { initializeForRequest(): Promise<void> },
      'initializeForRequest',
    ).mockResolvedValue(undefined);

    let activeTurns = 0;
    let maxActiveTurns = 0;
    const sendInput = vi.spyOn(internals, 'sendInputImpl').mockImplementation(async (content) => {
      activeTurns += 1;
      maxActiveTurns = Math.max(maxActiveTurns, activeTurns);
      await new Promise<void>((resolve) => setTimeout(resolve, content === 'first' ? 10 : 0));
      adapter.emit('complete', {
        id: `response-${content}`,
        role: 'assistant',
        content: `answer-${content}`,
      });
      activeTurns -= 1;
    });

    const first = adapter.requestResponse({
      role: 'user',
      content: 'first',
      attachments: [{
        type: 'file',
        name: 'note.txt',
        mimeType: 'text/plain',
        content: 'hello',
      }],
      metadata: { allowPartialOnTimeout: true, activeTimeoutMs: 1234 },
    });
    const second = adapter.requestResponse({ role: 'user', content: 'second' });

    await expect(Promise.all([first, second])).resolves.toMatchObject([
      { id: 'response-first', content: 'answer-first' },
      { id: 'response-second', content: 'answer-second' },
    ]);
    expect(maxActiveTurns).toBe(1);
    expect(sendInput).toHaveBeenNthCalledWith(
      1,
      'first',
      [expect.objectContaining({
        name: 'note.txt',
        type: 'text/plain',
        data: expect.any(String),
      })],
      { allowPartialOnTimeout: true, activeTimeoutMs: 1234 },
    );
  });

  it('keeps a drafted email with a bold subject and first-person wording out of thinking', async () => {
    const emailDraft = [
      '**Subject: Dingley test accounts**',
      '',
      'Hi [Name],',
      '',
      'I need to set up a small pool of Microsoft accounts in the Dingley tenant for testing.',
      '',
      'Could you either give me the User Administrator role temporarily, or create them yourself?',
    ].join('\n');
    const client = createSyntheticTurnClient([
      {
        method: 'turn/started',
        params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
      },
      {
        method: 'item/agentMessage/delta',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          itemId: 'message-1',
          delta: emailDraft,
        },
      },
      {
        method: 'item/completed',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          item: {
            id: 'message-1',
            type: 'agentMessage',
            phase: 'final_answer',
            text: emailDraft,
          },
        },
      },
      {
        method: 'turn/completed',
        params: {
          threadId: 'thread-1',
          turn: {
            id: 'turn-1',
            status: 'completed',
            usage: { input_tokens: 1, output_tokens: 1 },
          },
        },
      },
    ]);
    const adapter = new CodexCliAdapter();
    const assistantOutputs: Array<{
      content: string;
      metadata?: Record<string, unknown>;
      thinking?: unknown[];
    }> = [];
    adapter.on('output', (output: {
      type: string;
      content: string;
      metadata?: Record<string, unknown>;
      thinking?: unknown[];
    }) => {
      if (output.type === 'assistant') {
        assistantOutputs.push(output);
      }
    });
    (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
    (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

    await (adapter as unknown as {
      appServerSendMessageInner(message: string): Promise<void>;
    }).appServerSendMessageInner('Draft an email');

    expect(assistantOutputs).toHaveLength(2);
    for (const output of assistantOutputs) {
      expect(output.content).toBe(emailDraft);
      expect(output.metadata?.['accumulatedContent']).toBe(emailDraft);
      expect(output.thinking).toBeUndefined();
    }
  });

  describe('MCP elicitation approvals', () => {
    it('surfaces an MCP tool approval and round-trips the user decision', async () => {
      const adapter = new CodexCliAdapter({ approvalMode: 'suggest' });
      let requestHandler: ((request: {
        id: number | string;
        method: string;
        params: Record<string, unknown>;
      }) => Promise<unknown>) | null = null;
      const client = {
        setServerRequestHandler: vi.fn((handler: typeof requestHandler) => {
          requestHandler = handler;
        }),
      };
      const inputRequired = vi.fn();
      adapter.on('input_required', inputRequired);
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;

      (adapter as unknown as {
        attachAppServerRequestHandler(target: typeof client): void;
      }).attachAppServerRequestHandler(client);

      expect(requestHandler).not.toBeNull();
      const response = requestHandler!({
        id: 'mcp-approval-1',
        method: 'mcpServer/elicitation/request',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          serverName: 'orchestrator',
          mode: 'openai/form',
          message: 'Allow update_automation?',
          requestedSchema: { type: 'object', properties: {} },
          _meta: {
            codex_approval_kind: 'mcp_tool_call',
            tool_name: 'update_automation',
          },
        },
      });

      expect(inputRequired).toHaveBeenCalledWith(expect.objectContaining({
        id: 'codex_mcp_elicitation:mcp-approval-1',
        prompt: expect.stringContaining('Allow update_automation?'),
        metadata: expect.objectContaining({
          type: 'codex_mcp_approval',
          serverName: 'orchestrator',
          toolName: 'update_automation',
        }),
      }));
      expect(adapter.getRuntimeCapabilities().supportsPermissionPrompts).toBe(true);

      await (adapter as unknown as {
        sendRaw(value: string, permissionKey?: string): Promise<void>;
      }).sendRaw('Permission granted. Please proceed with the operation.');

      await expect(response).resolves.toEqual({
        action: 'accept',
        content: null,
        _meta: null,
      });
    });
  });

  describe('scoped app-server notification routing', () => {
    it('keeps the permanent compaction observer active during and after a turn subscription', async () => {
      const client = createSyntheticTurnClient([
        {
          method: 'turn/started',
          params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
        },
        {
          method: 'thread/compacted',
          params: { threadId: 'thread-1' },
        },
        {
          method: 'turn/completed',
          params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
        },
      ]);
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        appServerClient: typeof client;
        appServerThreadId: string;
        handleIdleAppServerNotification(notification: SyntheticNotification): void;
        captureTurn(input: unknown[]): Promise<unknown>;
      };
      internals.appServerClient = client;
      internals.appServerThreadId = 'thread-1';
      const compactedOutputs: unknown[] = [];
      adapter.on('output', (output: { metadata?: Record<string, unknown> }) => {
        if (output.metadata?.['threadCompacted']) compactedOutputs.push(output);
      });
      client.subscribeNotifications((notification) => {
        internals.handleIdleAppServerNotification(notification);
      });

      await internals.captureTurn([{ type: 'text', text: 'test', text_elements: [] }]);
      expect(compactedOutputs).toHaveLength(1);

      client.notificationHandler?.({
        method: 'thread/compacted',
        params: { threadId: 'thread-1' },
      });
      expect(compactedOutputs).toHaveLength(2);
    });

    it('observes a contextCompaction item once, even when a legacy build also sends thread/compacted', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        appServerThreadId: string;
        handleIdleAppServerNotification(notification: SyntheticNotification): void;
      };
      internals.appServerThreadId = 'thread-1';
      const compactedOutputs: unknown[] = [];
      adapter.on('output', (output: { metadata?: Record<string, unknown> }) => {
        if (output.metadata?.['threadCompacted']) compactedOutputs.push(output);
      });
      const item = { type: 'contextCompaction', id: 'compaction-item' };

      internals.handleIdleAppServerNotification({
        method: 'item/started',
        params: { threadId: 'thread-1', turnId: 'compact-turn', item },
      });
      expect(compactedOutputs).toHaveLength(0);

      internals.handleIdleAppServerNotification({
        method: 'item/completed',
        params: { threadId: 'thread-1', turnId: 'compact-turn', item },
      });
      expect(compactedOutputs).toHaveLength(1);
      internals.handleIdleAppServerNotification({
        method: 'thread/compacted',
        params: { threadId: 'thread-1', turnId: 'compact-turn' },
      });
      internals.handleIdleAppServerNotification({
        method: 'item/completed',
        params: { threadId: 'child-thread', turnId: 'child-turn', item },
      });
      expect(compactedOutputs).toHaveLength(1);
    });

    it('publishes provider compaction busy/idle state and lifecycle metadata between AIO turns', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        appServerThreadId: string;
        handleIdleAppServerNotification(notification: SyntheticNotification): void;
      };
      internals.appServerThreadId = 'thread-1';
      const statuses: string[] = [];
      const lifecycle: string[] = [];
      adapter.on('status', (status: string) => statuses.push(status));
      adapter.on('output', (output: { metadata?: Record<string, unknown> }) => {
        const status = output.metadata?.['providerCompaction'];
        if (typeof status === 'string') lifecycle.push(status);
      });
      const params = {
        threadId: 'thread-1', turnId: 'compact-turn', item: { type: 'contextCompaction', id: 'compaction-item' },
      };

      internals.handleIdleAppServerNotification({ method: 'item/started', params });
      expect(adapter.isProviderCompacting()).toBe(true);
      internals.handleIdleAppServerNotification({ method: 'item/completed', params });
      expect(adapter.isProviderCompacting()).toBe(true);
      internals.handleIdleAppServerNotification({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'compact-turn', status: 'completed' } },
      });

      expect(statuses).toEqual(['busy', 'idle']);
      expect(lifecycle).toEqual(['started', 'completed']);
      expect(adapter.isProviderCompacting()).toBe(false);
    });

    it('holds a user send during provider compaction and releases it on completion', async () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        appServerThreadId: string;
        handleIdleAppServerNotification(notification: SyntheticNotification): void;
        appServerSendMessage(message: string): Promise<void>;
        appServerSendMessageInner(message: string): Promise<void>;
      };
      internals.appServerThreadId = 'thread-1';
      const send = vi.spyOn(internals, 'appServerSendMessageInner').mockResolvedValue(undefined);
      const params = {
        threadId: 'thread-1', turnId: 'compact-turn', item: { type: 'contextCompaction', id: 'compaction-item' },
      };
      internals.handleIdleAppServerNotification({ method: 'item/started', params });

      const pending = internals.appServerSendMessage('held message');
      await Promise.resolve();
      expect(send).not.toHaveBeenCalled();

      internals.handleIdleAppServerNotification({ method: 'item/completed', params });
      await Promise.resolve();
      expect(send).not.toHaveBeenCalled();
      internals.handleIdleAppServerNotification({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'compact-turn', status: 'completed' } },
      });
      await pending;
      expect(send).toHaveBeenCalledExactlyOnceWith('held message', undefined, 0, undefined, undefined);
    });

    it('returns to idle after a compaction-delayed steer finds no active turn and accepts later input', async () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        appServerThreadId: string;
        isSpawned: boolean;
        useAppServer: boolean;
        getAppServerClient(): object | null;
        handleIdleAppServerNotification(notification: SyntheticNotification): void;
        appServerSendMessage(message: string): Promise<void>;
        sendInputImpl(message: string): Promise<void>;
      };
      internals.appServerThreadId = 'thread-1';
      const statuses: string[] = [];
      adapter.on('status', (status: string) => statuses.push(status));
      const params = {
        threadId: 'thread-1', turnId: 'compact-turn', item: { type: 'contextCompaction', id: 'compaction-item' },
      };
      internals.handleIdleAppServerNotification({ method: 'item/started', params });

      const steering = adapter.executeContextAction('steer-turn');
      await Promise.resolve();
      internals.handleIdleAppServerNotification({ method: 'item/completed', params });
      internals.handleIdleAppServerNotification({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'compact-turn', status: 'completed' } },
      });

      await expect(steering).resolves.toEqual({ proof: 'none', skipped: 'turn-not-active' });
      expect(statuses).toEqual(['busy', 'idle']);

      internals.isSpawned = true;
      internals.useAppServer = true;
      vi.spyOn(internals, 'getAppServerClient').mockReturnValue({});
      const send = vi.spyOn(internals, 'appServerSendMessage').mockResolvedValue(undefined);
      await internals.sendInputImpl('after compaction');

      expect(send).toHaveBeenCalledExactlyOnceWith('after compaction', undefined, undefined, undefined);
      expect(statuses).toEqual(['busy', 'idle', 'busy', 'idle']);
    });

    it('infers an unseen Compact rejection while steering and retries once after turn completion', async () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        appServerThreadId: string;
        appServerRuntime: { steerActiveTurn(): Promise<boolean> };
        handleIdleAppServerNotification(notification: SyntheticNotification): void;
      };
      internals.appServerThreadId = 'thread-1';
      const steer = vi.spyOn(internals.appServerRuntime, 'steerActiveTurn')
        .mockRejectedValueOnce(new Error('failed to submit turn input: ActiveTurnNotSteerable { turn_kind: Compact }'))
        .mockResolvedValueOnce(false);
      const statuses: string[] = [];
      const lifecycle: string[] = [];
      adapter.on('status', (status: string) => statuses.push(status));
      adapter.on('output', (output: { metadata?: Record<string, unknown> }) => {
        const phase = output.metadata?.['providerCompaction'];
        if (typeof phase === 'string') lifecycle.push(phase);
      });

      const steering = adapter.executeContextAction('steer-turn');
      await vi.waitFor(() => expect(steer).toHaveBeenCalledOnce());
      const params = {
        threadId: 'thread-1', turnId: 'compact-turn', item: { type: 'contextCompaction', id: 'compaction-item' },
      };
      internals.handleIdleAppServerNotification({ method: 'item/started', params });
      internals.handleIdleAppServerNotification({ method: 'item/completed', params });
      expect(steer).toHaveBeenCalledOnce();
      internals.handleIdleAppServerNotification({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'compact-turn', status: 'completed' } },
      });

      await expect(steering).resolves.toEqual({ proof: 'none', skipped: 'turn-not-active' });
      expect(steer).toHaveBeenCalledTimes(2);
      expect(lifecycle).toEqual(['started', 'completed']);
      expect(statuses).toEqual(['busy', 'idle']);
    });

    it('does not publish idle when provider compaction starts before a successful send unwinds', async () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        appServerThreadId: string;
        isSpawned: boolean;
        useAppServer: boolean;
        getAppServerClient(): object | null;
        handleIdleAppServerNotification(notification: SyntheticNotification): void;
        appServerSendMessage(message: string): Promise<void>;
        sendInputImpl(message: string): Promise<void>;
      };
      internals.appServerThreadId = 'thread-1';
      internals.isSpawned = true;
      internals.useAppServer = true;
      vi.spyOn(internals, 'getAppServerClient').mockReturnValue({});
      const statuses: string[] = [];
      adapter.on('status', (status: string) => statuses.push(status));
      const params = {
        threadId: 'thread-1', turnId: 'compact-turn', item: { type: 'contextCompaction', id: 'compaction-item' },
      };
      vi.spyOn(internals, 'appServerSendMessage').mockImplementation(async () => {
        internals.handleIdleAppServerNotification({ method: 'item/started', params });
      });

      await internals.sendInputImpl('send before compaction');

      expect(adapter.isProviderCompacting()).toBe(true);
      expect(statuses).not.toContain('idle');
      internals.handleIdleAppServerNotification({ method: 'item/completed', params });
      internals.handleIdleAppServerNotification({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'compact-turn', status: 'completed' } },
      });
      expect(statuses.at(-1)).toBe('idle');
    });

    it('does not publish idle when a recoverable send failure leaves provider compaction running', async () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        appServerThreadId: string;
        isSpawned: boolean;
        useAppServer: boolean;
        getAppServerClient(): object | null;
        handleIdleAppServerNotification(notification: SyntheticNotification): void;
        appServerSendMessage(message: string): Promise<void>;
        sendInputImpl(message: string): Promise<void>;
      };
      internals.appServerThreadId = 'thread-1';
      internals.isSpawned = true;
      internals.useAppServer = true;
      vi.spyOn(internals, 'getAppServerClient').mockReturnValue({});
      const statuses: string[] = [];
      adapter.on('status', (status: string) => statuses.push(status));
      const params = {
        threadId: 'thread-1', turnId: 'compact-turn', item: { type: 'contextCompaction', id: 'compaction-item' },
      };
      vi.spyOn(internals, 'appServerSendMessage').mockImplementation(async () => {
        internals.handleIdleAppServerNotification({ method: 'item/started', params });
        throw new Error('connection reset by peer');
      });

      await expect(internals.sendInputImpl('send before failure')).rejects.toThrow(/connection reset/);

      expect(adapter.isProviderCompacting()).toBe(true);
      expect(statuses).not.toContain('idle');
      internals.handleIdleAppServerNotification({ method: 'item/completed', params });
      internals.handleIdleAppServerNotification({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'compact-turn', status: 'completed' } },
      });
      expect(statuses.at(-1)).toBe('idle');
    });

    it('infers provider compaction from a strict rejection and retries the user send exactly once after turn completion', async () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        appServerThreadId: string;
        handleIdleAppServerNotification(notification: SyntheticNotification): void;
        appServerSendMessage(message: string): Promise<void>;
        appServerSendMessageInner(message: string): Promise<void>;
      };
      internals.appServerThreadId = 'thread-1';
      const send = vi.spyOn(internals, 'appServerSendMessageInner')
        .mockRejectedValueOnce(new Error('failed to submit turn input: ActiveTurnNotSteerable { turn_kind: Compact }'))
        .mockResolvedValueOnce(undefined);

      const pending = internals.appServerSendMessage('race message');
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      internals.handleIdleAppServerNotification({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'provider-compact-turn', status: 'completed' } },
      });

      await pending;
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('keeps a rejection-first compaction gated through item completion and hands busy state to the retry', async () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        appServerThreadId: string;
        handleIdleAppServerNotification(notification: SyntheticNotification): void;
        appServerSendMessage(message: string): Promise<void>;
        appServerSendMessageInner(message: string): Promise<void>;
      };
      internals.appServerThreadId = 'thread-1';
      let releaseRetry!: () => void;
      const retry = new Promise<void>((resolve) => { releaseRetry = resolve; });
      const send = vi.spyOn(internals, 'appServerSendMessageInner')
        .mockRejectedValueOnce(new Error('failed to submit turn input: ActiveTurnNotSteerable { turn_kind: Compact }'))
        .mockImplementationOnce(async () => retry);
      const statuses: string[] = [];
      const lifecycle: string[] = [];
      const lifecycleTurnIds: unknown[] = [];
      adapter.on('status', (status: string) => statuses.push(status));
      adapter.on('output', (output: { metadata?: Record<string, unknown> }) => {
        const phase = output.metadata?.['providerCompaction'];
        if (typeof phase === 'string') {
          lifecycle.push(phase);
          lifecycleTurnIds.push(output.metadata?.['providerCompactionTurnId']);
        }
      });
      const params = {
        threadId: 'thread-1', turnId: 'compact-turn', item: { type: 'contextCompaction', id: 'compaction-item' },
      };

      const pending = internals.appServerSendMessage('race message');
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      internals.handleIdleAppServerNotification({ method: 'item/started', params });
      internals.handleIdleAppServerNotification({ method: 'item/completed', params });
      await Promise.resolve();

      expect(send).toHaveBeenCalledOnce();
      expect(lifecycle).toEqual(['started']);
      internals.handleIdleAppServerNotification({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'compact-turn', status: 'completed' } },
      });
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));

      expect(statuses).toEqual(['busy']);
      expect(lifecycle).toEqual(['started', 'completed']);
      expect(lifecycleTurnIds).toEqual([null, 'compact-turn']);
      releaseRetry();
      await pending;
    });

    it('serializes multiple user sends released behind the same compaction', async () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        isSpawned: boolean;
        useAppServer: boolean;
        getAppServerClient(): object | null;
        appServerSendMessage(message: string): Promise<void>;
        sendInputImpl(message: string): Promise<void>;
      };
      internals.isSpawned = true;
      internals.useAppServer = true;
      vi.spyOn(internals, 'getAppServerClient').mockReturnValue({});
      let releaseFirst!: () => void;
      const firstTurn = new Promise<void>((resolve) => { releaseFirst = resolve; });
      const send = vi.spyOn(internals, 'appServerSendMessage')
        .mockImplementationOnce(async () => firstTurn)
        .mockResolvedValueOnce(undefined);

      const first = internals.sendInputImpl('first');
      const second = internals.sendInputImpl('second');
      await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
      expect(send).toHaveBeenLastCalledWith('first', undefined, undefined, undefined);

      releaseFirst();
      await first;
      await second;
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenLastCalledWith('second', undefined, undefined, undefined);
    });

    it('returns to idle when a compaction wait pauses the send for user action', async () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        isSpawned: boolean;
        useAppServer: boolean;
        getAppServerClient(): object | null;
        appServerSendMessage(message: string): Promise<void>;
        sendInputImpl(message: string): Promise<void>;
      };
      internals.isSpawned = true;
      internals.useAppServer = true;
      vi.spyOn(internals, 'getAppServerClient').mockReturnValue({});
      vi.spyOn(internals, 'appServerSendMessage').mockRejectedValue(
        new CodexContextRecoveryPausedError('Codex compaction stalled', 'compaction-unobserved'),
      );
      const statuses: string[] = [];
      adapter.on('status', (status: string) => statuses.push(status));

      await expect(internals.sendInputImpl('held')).rejects.toBeInstanceOf(CodexContextRecoveryPausedError);

      expect(statuses).toEqual(['busy', 'idle']);
    });
  });

  describe('context-pressure diagnostics', () => {
    it('enables diagnostics only for the exact flag value 1', () => {
      const isEnabled = (codexCliAdapterModule as unknown as {
        isCodexContextDiagnosticsEnabled?: (env?: NodeJS.ProcessEnv) => boolean;
      }).isCodexContextDiagnosticsEnabled;

      expect(isEnabled).toBeTypeOf('function');
      expect(isEnabled?.({ AIO_CODEX_CONTEXT_DIAGNOSTICS: '1' })).toBe(true);
      expect(isEnabled?.({ AIO_CODEX_CONTEXT_DIAGNOSTICS: 'true' })).toBe(false);
      expect(isEnabled?.({ AIO_CODEX_CONTEXT_DIAGNOSTICS: '01' })).toBe(false);
      expect(isEnabled?.({})).toBe(false);
    });

    it('is disabled by default and leaves a complete app-server turn unchanged', async () => {
      delete process.env['AIO_CODEX_CONTEXT_DIAGNOSTICS'];
      const diagnosticInfo = vi.spyOn(getLogger('CodexContextDiagnostics'), 'info');
      const adapter = new CodexCliAdapter();

      const result = await runCompleteSyntheticTurn(adapter);

      expect(diagnosticInfo).not.toHaveBeenCalled();
      expect((adapter as unknown as { contextDiagnostics: unknown }).contextDiagnostics).toBeNull();
      expect(result.outputs).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'assistant', content: 'Synthetic assistant response' }),
      ]));
      expect(result.contexts).toEqual([
        expect.objectContaining({ used: 120, total: 1_000 }),
        expect.objectContaining({ used: 120, total: 1_000 }),
      ]);
      expect(result.completions).toEqual([
        expect.objectContaining({ content: 'Synthetic assistant response' }),
      ]);
    });

    it('records the enabled root/subagent lifecycle in numeric order', () => {
      process.env['AIO_CODEX_CONTEXT_DIAGNOSTICS'] = '1';
      const records: CodexContextDiagnosticRecord[] = [];
      vi.spyOn(getLogger('CodexContextDiagnostics'), 'info').mockImplementation((message, data) => {
        if (message === 'context-pressure-observation') {
          records.push(data as unknown as CodexContextDiagnosticRecord);
        }
      });
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): unknown;
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const state = internals.createTurnCaptureState('thread-1');

      for (const notification of [
        { method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } },
        { method: 'item/completed', params: { threadId: 'thread-1', item: { type: 'commandExecution', aggregatedOutput: 'abc' } } },
        {
          method: 'thread/tokenUsage/updated',
          params: {
            threadId: 'thread-1',
            tokenUsage: {
              last: { totalTokens: 100, inputTokens: 90, cachedInputTokens: 50, outputTokens: 10, reasoningOutputTokens: 4 },
              total: { totalTokens: 500, inputTokens: 450, cachedInputTokens: 300, outputTokens: 50, reasoningOutputTokens: 20 },
              modelContextWindow: 1_000,
            },
          },
        },
        { method: 'item/completed', params: { threadId: 'subagent-1', item: { type: 'dynamicToolCall', output: 'subagent-output' } } },
        { method: 'item/completed', params: { threadId: 'thread-1', item: { type: 'mcpToolCall', output: 'xy' } } },
        {
          method: 'thread/tokenUsage/updated',
          params: {
            threadId: 'thread-1',
            tokenUsage: {
              last: { totalTokens: 140, inputTokens: 125, cachedInputTokens: 70, outputTokens: 15, reasoningOutputTokens: 6 },
              total: { totalTokens: 580, inputTokens: 520, cachedInputTokens: 340, outputTokens: 60, reasoningOutputTokens: 26 },
              modelContextWindow: 1_000,
            },
          },
        },
        { method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } },
      ]) {
        internals.handleTurnNotification(state, notification);
      }

      expect(records.map((record) => record.kind)).toEqual([
        'turn-start',
        'item-completed',
        'token-usage',
        'item-completed',
        'item-completed',
        'token-usage',
        'turn-complete',
      ]);
      expect(records.filter((record) => record.kind === 'item-completed')).toEqual([
        expect.objectContaining({ itemSequence: 1, itemClass: 'command', rootThread: true }),
        expect.objectContaining({ itemSequence: 2, itemClass: 'dynamic', rootThread: false }),
        expect.objectContaining({ itemSequence: 3, itemClass: 'mcp', rootThread: true }),
      ]);
      expect(records.filter((record) => record.kind === 'token-usage')).toEqual([
        expect.objectContaining({ requestSequence: 1, rootItemsSincePreviousUsage: 1 }),
        expect.objectContaining({ requestSequence: 2, rootItemsSincePreviousUsage: 1 }),
      ]);
      expect(records.at(-1)).toMatchObject({
        kind: 'turn-complete',
        requestSequence: 2,
        rootItems: 2,
        subagentItems: 1,
        completionStatus: 'completed',
      });
    });

    it.each([
      ['failed', 'failed'],
      ['interrupted', 'interrupted'],
      [null, 'unknown'],
    ] as const)('records %s terminal turns as %s', (turnStatus, expectedStatus) => {
      process.env['AIO_CODEX_CONTEXT_DIAGNOSTICS'] = '1';
      const records: CodexContextDiagnosticRecord[] = [];
      vi.spyOn(getLogger('CodexContextDiagnostics'), 'info').mockImplementation((message, data) => {
        if (message === 'context-pressure-observation') records.push(data as unknown as CodexContextDiagnosticRecord);
      });
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        completeTurn(state: unknown, turn: { id: string; status: string } | null): void;
        createTurnCaptureState(threadId: string): unknown;
        handleTurnNotification(state: unknown, notification: { method: string; params: Record<string, unknown> }): void;
      };
      const state = internals.createTurnCaptureState('thread-1');
      internals.handleTurnNotification(state, {
        method: 'turn/started',
        params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
      });

      if (turnStatus === null) {
        internals.completeTurn(state, null);
      } else {
        internals.handleTurnNotification(state, {
          method: 'turn/completed',
          params: { threadId: 'thread-1', turn: { id: 'turn-1', status: turnStatus } },
        });
      }

      expect(records.at(-1)).toMatchObject({
        kind: 'turn-complete',
        completionStatus: expectedStatus,
      });
    });

    it('finishes an abandoned active diagnostic turn as unknown in capture cleanup', async () => {
      process.env['AIO_CODEX_CONTEXT_DIAGNOSTICS'] = '1';
      const records: CodexContextDiagnosticRecord[] = [];
      vi.spyOn(getLogger('CodexContextDiagnostics'), 'info').mockImplementation((message, data) => {
        if (message === 'context-pressure-observation') records.push(data as unknown as CodexContextDiagnosticRecord);
      });
      const adapter = new CodexCliAdapter({ timeout: 1 });
      const client = createSyntheticTurnClient([{
        method: 'turn/started',
        params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
      }]);
      (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
      (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

      vi.useFakeTimers();
      try {
        const capture = (adapter as unknown as { captureTurn(input: unknown[]): Promise<unknown> })
          .captureTurn([{ type: 'text', text: 'synthetic', text_elements: [] }]);
        const rejection = expect(capture).rejects.toThrow(/no notifications received/i);
        await vi.advanceTimersByTimeAsync(2);
        await rejection;
      } finally {
        vi.useRealTimers();
      }

      expect(records.at(-1)).toMatchObject({
        kind: 'turn-complete',
        completionStatus: 'unknown',
      });
    });

    it('records manual compaction RPC stages while requiring observed completion', async () => {
      process.env['AIO_CODEX_CONTEXT_DIAGNOSTICS'] = '1';
      const records: CodexContextDiagnosticRecord[] = [];
      vi.spyOn(getLogger('CodexContextDiagnostics'), 'info').mockImplementation((message, data) => {
        if (message === 'context-pressure-observation') {
          records.push(data as unknown as CodexContextDiagnosticRecord);
        }
      });
      const adapter = new CodexCliAdapter();
      const request = vi.fn()
        .mockImplementationOnce(async () => {
          (adapter as unknown as {
            contextCostController: { recordCompactionObserved(tokens: number): void };
          }).contextCostController.recordCompactionObserved(0);
          return { success: true };
        })
        .mockRejectedValueOnce(new Error('synthetic compaction failure'));
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
      (adapter as unknown as { appServerClient: { request: typeof request } }).appServerClient = { request };
      (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

      await expect(adapter.compactContext()).resolves.toBe(true);
      await expect(adapter.compactContext()).resolves.toBe(false);

      expect(records.filter((record) => record.kind === 'compaction-rpc')).toEqual([
        expect.objectContaining({ stage: 'requested' }),
        expect.objectContaining({ stage: 'accepted' }),
        expect.objectContaining({ stage: 'requested' }),
        expect.objectContaining({ stage: 'failed' }),
      ]);
      expect(request).toHaveBeenCalledTimes(2);
      expect(request).toHaveBeenNthCalledWith(1, 'thread/compact/start', { threadId: 'thread-1' });
      expect(request).toHaveBeenNthCalledWith(2, 'thread/compact/start', { threadId: 'thread-1' });
    });

    it('isolates a throwing sink and logs one bounded warning while the turn completes normally', async () => {
      process.env['AIO_CODEX_CONTEXT_DIAGNOSTICS'] = '1';
      const warning = vi.spyOn(getLogger('CodexContextDiagnostics'), 'warn').mockImplementation(() => undefined);
      const adapter = new CodexCliAdapter();
      const throwingSink: CodexContextDiagnosticSink = {
        write: () => {
          throw new Error('synthetic sink failure containing raw notification data');
        },
      };
      (adapter as unknown as { contextDiagnosticsSink: CodexContextDiagnosticSink }).contextDiagnosticsSink = throwingSink;

      const result = await runCompleteSyntheticTurn(adapter);

      expect(result.outputs).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'assistant', content: 'Synthetic assistant response' }),
      ]));
      expect(result.contexts).toEqual([
        expect.objectContaining({ used: 120, total: 1_000 }),
        expect.objectContaining({ used: 120, total: 1_000 }),
      ]);
      expect(result.completions).toHaveLength(1);
      expect(warning).toHaveBeenCalledTimes(1);
      expect(warning).toHaveBeenCalledWith('Context-pressure diagnostic write failed');
      expect(JSON.stringify(warning.mock.calls)).not.toContain('synthetic sink failure');
      expect(JSON.stringify(warning.mock.calls)).not.toContain('thread/tokenUsage/updated');
    });
  });

  describe('LT-090: cost tracking when turn/completed has no usage', () => {
    it('records disjoint cost/usage from thread/tokenUsage/updated when turn.usage is absent', async () => {
      const adapter = new CodexCliAdapter();
      const client = createSyntheticTurnClient([
        { method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } },
        {
          method: 'thread/tokenUsage/updated',
          params: {
            threadId: 'thread-1',
            tokenUsage: {
              last: { totalTokens: 120, inputTokens: 100, cachedInputTokens: 80, outputTokens: 20, reasoningOutputTokens: 4 },
              total: { totalTokens: 120, inputTokens: 100, cachedInputTokens: 80, outputTokens: 20, reasoningOutputTokens: 4 },
              modelContextWindow: 1_000,
            },
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'thread-1',
            turnId: 'turn-1',
            item: { id: 'message-1', type: 'agentMessage', phase: 'final_answer', text: 'Real reply, no turn usage' },
          },
        },
        {
          // The LT-090 case: `turn/completed` fires but carries no `usage` field,
          // reproduced live across a trivial reply, a substantive prose turn,
          // and a tool-using turn in the same session.
          method: 'turn/completed',
          params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
        },
      ]);
      const completions: Array<{
        usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number; cost?: number };
      }> = [];
      adapter.on('complete', (response) => completions.push(response));
      (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
      (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

      await (adapter as unknown as {
        appServerSendMessageInner(message: string): Promise<void>;
      }).appServerSendMessageInner('trigger a turn with no turn.usage');

      expect(completions).toHaveLength(1);
      expect(completions[0].usage).toBeDefined();
      expect(completions[0].usage?.inputTokens).toBe(20);
      expect(completions[0].usage?.outputTokens).toBe(16);
      expect(completions[0].usage).toMatchObject({ cacheReadTokens: 80, reasoningTokens: 4 });
      expect(completions[0].usage?.totalTokens).toBe(120);
      expect(completions[0].usage?.cost).toBeGreaterThan(0);
    });

    it('leaves usage undefined, rather than fabricating a zero-cost entry, when neither turn.usage nor a tokenUsage notification arrived', async () => {
      const adapter = new CodexCliAdapter();
      const client = createSyntheticTurnClient([
        { method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } },
        {
          method: 'item/completed',
          params: {
            threadId: 'thread-1',
            turnId: 'turn-1',
            item: { id: 'message-1', type: 'agentMessage', phase: 'final_answer', text: 'No usage anywhere' },
          },
        },
        {
          method: 'turn/completed',
          params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
        },
      ]);
      const completions: Array<{ usage?: unknown }> = [];
      adapter.on('complete', (response) => completions.push(response));
      (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
      (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

      await (adapter as unknown as {
        appServerSendMessageInner(message: string): Promise<void>;
      }).appServerSendMessageInner('trigger a turn with no usage data at all');

      expect(completions).toHaveLength(1);
      expect(completions[0].usage).toBeUndefined();
    });

    it('does not carry a stale tokenUsage sample from one turn into the next turn that receives none', async () => {
      const adapter = new CodexCliAdapter();
      let turn = 0;
      const client = createSyntheticTurnClient([]);
      client.request.mockImplementation(async (method: string) => {
        if (method !== 'turn/start') throw new Error(`Unexpected synthetic RPC: ${method}`);
        turn += 1;
        const turnId = `turn-${turn}`;
        if (turn === 1) {
          client.notificationHandler?.({
            method: 'thread/tokenUsage/updated',
            params: {
              threadId: 'thread-1',
              tokenUsage: {
                last: { totalTokens: 120, inputTokens: 100, outputTokens: 20 },
                total: { totalTokens: 120, inputTokens: 100, outputTokens: 20 },
                modelContextWindow: 1_000,
              },
            },
          });
        }
        client.notificationHandler?.({
          method: 'item/completed',
          params: {
            threadId: 'thread-1',
            turnId,
            item: { id: `message-${turn}`, type: 'agentMessage', phase: 'final_answer', text: `reply ${turn}` },
          },
        });
        client.notificationHandler?.({
          method: 'turn/completed',
          params: { threadId: 'thread-1', turn: { id: turnId, status: 'completed' } },
        });
        return { turn: { id: turnId, status: 'inProgress' } };
      });

      const completions: Array<{ usage?: { totalTokens?: number } }> = [];
      adapter.on('complete', (response) => completions.push(response));
      (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
      (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';
      const send = (message: string) => (adapter as unknown as {
        appServerSendMessageInner(message: string): Promise<void>;
      }).appServerSendMessageInner(message);

      await send('first');
      await send('second');

      expect(completions).toHaveLength(2);
      expect(completions[0].usage?.totalTokens).toBe(120);
      expect(completions[1].usage).toBeUndefined();
    });
  });

  describe('structured usage-limit signal', () => {
    const unrecognisableMessage = 'Request could not be completed (code 7).';

    it.each([
      ['error notification', [
        { method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } },
        {
          method: 'error',
          params: {
            threadId: 'thread-1',
            turnId: 'turn-1',
            willRetry: false,
            error: { message: unrecognisableMessage, codexErrorInfo: 'usageLimitExceeded' },
          },
        },
        { method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'failed' } } },
      ]],
      ['turn/completed error (snake case)', [
        { method: 'turn/started', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } },
        {
          method: 'turn/completed',
          params: {
            threadId: 'thread-1',
            turn: {
              id: 'turn-1',
              status: 'failed',
              error: { message: unrecognisableMessage, codex_error_info: 'usage_limit_exceeded' },
            },
          },
        },
      ]],
    ])('attaches quota diagnostics from %s so limit detection needs no text match', async (_label, notifications) => {
      const adapter = new CodexCliAdapter();
      const client = createSyntheticTurnClient(notifications as SyntheticNotification[]);
      (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
      (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

      const error = await (adapter as unknown as {
        appServerSendMessageInner(message: string): Promise<void>;
      }).appServerSendMessageInner('hit the limit').then(() => null, (caught: unknown) => caught);

      expect(error).toBeInstanceOf(Error);
      expect((error as { quota?: unknown }).quota).toMatchObject({ exhausted: true });
      const message = (error as Error).message;
      expect(message).toContain('[codex_error_info:');
      expect(detectErrorProviderLimit(error, message)).not.toBeNull();
    });
  });

  describe('turn cost governor', () => {
    function installSyntheticCostClient(
      adapter: CodexCliAdapter,
      options: {
        completeInsteadOfInterrupt?: boolean;
        requestSharedRecovery?: boolean;
        /** `context-item` replays what codex-cli 0.156.1 sends: no `thread/compacted`, only a compaction turn. */
        /** `held` starts the compaction turn and leaves it running until `finishCompaction` is called. */
        compactionSignal?: 'legacy' | 'context-item' | 'held';
      } = {},
    ) {
      const order: string[] = [];
      const turnInputs: string[] = [];
      // LT-657: which channel carried each turn's text.
      const turnChannels: Array<'user' | 'developer'> = [];
      let pendingDeveloperText: string | null = null;
      const interruptedTurnIds: unknown[] = [];
      let turnSequence = 0;
      const compactionItem = { type: 'contextCompaction', id: 'compaction-item' };
      const compactionParams = { threadId: 'thread-1', turnId: 'compact-turn' };
      const finishCompaction = (status: 'completed' | 'failed' | 'interrupted'): void => {
        if (status === 'completed') {
          client.notificationHandler?.({ method: 'item/completed', params: { ...compactionParams, item: compactionItem } });
        }
        client.notificationHandler?.({
          method: 'turn/completed',
          params: { threadId: 'thread-1', turn: { id: 'compact-turn', status } },
        });
      };
      const client: SyntheticNotificationHost & {
        exitPromise: Promise<void>;
        request(method: string, params?: Record<string, unknown>): Promise<unknown>;
        setNotificationHandler(handler: SyntheticNotificationHost['notificationHandler']): void;
        subscribeNotifications: typeof subscribeSyntheticNotification;
      } = {
        notificationHandler: null,
        exitPromise: new Promise<void>(() => { /* intentionally pending */ }),
        request: vi.fn(async (method: string, params: Record<string, unknown>) => {
          order.push(method);
          // Recovery asks whether a Codex goal will resume the task by itself.
          if (method === 'thread/goal/get') return { goal: null };
          if (method === 'thread/inject_items') {
            const items = params['items'] as Array<{ role: string; content: Array<{ text: string }> }>;
            if (items.some((item) => item.role !== 'developer')) throw new Error('non-developer injected item');
            pendingDeveloperText = items.map((item) => item.content.map((c) => c.text).join('')).join('\n');
            return {};
          }
          if (method === 'turn/start') {
            turnSequence += 1;
            const input = params['input'] as Array<{ type: string; text?: string }>;
            const userText = input.find((item) => item.type === 'text')?.text;
            turnInputs.push(userText ?? pendingDeveloperText ?? '');
            turnChannels.push(userText === undefined && pendingDeveloperText !== null ? 'developer' : 'user');
            pendingDeveloperText = null;
            const turnId = `turn-${turnSequence}`;
            client.notificationHandler?.({
              method: 'turn/started',
              params: { threadId: 'thread-1', turn: { id: turnId } },
            });
            if (turnSequence === 1) {
              client.notificationHandler?.({
                method: 'thread/tokenUsage/updated',
                params: {
                  threadId: 'thread-1',
                  turnId,
                  tokenUsage: {
                    last: { totalTokens: 90 },
                    total: { totalTokens: 400 },
                    modelContextWindow: 100,
                  },
                },
              });
              if (options.requestSharedRecovery) {
                queueMicrotask(() => {
                  void adapter.executeContextAction('controlled-recovery');
                });
              }
              if (options.completeInsteadOfInterrupt) {
                client.notificationHandler?.({
                  method: 'turn/completed',
                  params: {
                    threadId: 'thread-1',
                    turn: { id: turnId, status: 'completed', usage: { input_tokens: 90, output_tokens: 10 } },
                  },
                });
              }
            } else {
              client.notificationHandler?.({
                method: 'item/completed',
                params: {
                  threadId: 'thread-1',
                  turnId,
                  item: { id: 'continued-answer', type: 'agentMessage', phase: 'final_answer', text: 'Continued safely' },
                },
              });
              client.notificationHandler?.({
                method: 'turn/completed',
                params: {
                  threadId: 'thread-1',
                  turn: { id: turnId, status: 'completed', usage: { input_tokens: 20, output_tokens: 5 } },
                },
              });
            }
            return { turn: { id: turnId, status: 'inProgress' } };
          }
          if (method === 'turn/interrupt') {
            interruptedTurnIds.push(params['turnId']);
            if (params['turnId'] === 'compact-turn') {
              finishCompaction('interrupted');
              return { success: true };
            }
            if (!options.completeInsteadOfInterrupt) {
              client.notificationHandler?.({
                method: 'turn/completed',
                params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'interrupted' } },
              });
            }
            return { success: true };
          }
          if (method === 'thread/compact/start') {
            if (options.compactionSignal === 'held') {
              setTimeout(() => {
                client.notificationHandler?.({
                  method: 'turn/started',
                  params: { threadId: 'thread-1', turn: { id: 'compact-turn', status: 'inProgress' } },
                });
                client.notificationHandler?.({ method: 'item/started', params: { ...compactionParams, item: compactionItem } });
              }, 0);
              return {};
            }
            if (options.compactionSignal === 'context-item') {
              // The real server answers the RPC first and reports the compaction later.
              setTimeout(() => {
                const turn = { id: 'compact-turn', status: 'inProgress' };
                const item = { type: 'contextCompaction', id: 'compaction-item' };
                const params = { threadId: 'thread-1', turnId: turn.id };
                client.notificationHandler?.({ method: 'turn/started', params: { threadId: 'thread-1', turn } });
                client.notificationHandler?.({ method: 'item/started', params: { ...params, item } });
                client.notificationHandler?.({ method: 'item/completed', params: { ...params, item } });
                client.notificationHandler?.({
                  method: 'turn/completed',
                  params: { threadId: 'thread-1', turn: { ...turn, status: 'completed' } },
                });
              }, 0);
              return {};
            }
            client.notificationHandler?.({
              method: 'thread/compacted',
              params: { threadId: 'thread-1' },
            });
            return {};
          }
          throw new Error(`Unexpected synthetic RPC: ${method}`);
        }),
        setNotificationHandler(handler: typeof client.notificationHandler): void {
          this.notificationHandler = handler;
        },
        subscribeNotifications: subscribeSyntheticNotification,
      };
      const internals = adapter as unknown as {
        appServerClient: typeof client;
        appServerThreadId: string;
        handleIdleAppServerNotification(notification: { method: string; params: Record<string, unknown> }): void;
        useAppServer: boolean;
      };
      internals.appServerClient = client;
      internals.appServerThreadId = 'thread-1';
      internals.useAppServer = true;
      client.setNotificationHandler((notification) => internals.handleIdleAppServerNotification(notification));
      return { client, order, turnInputs, turnChannels, interruptedTurnIds, finishCompaction };
    }

    function collectRecoveryOutputs(adapter: CodexCliAdapter) {
      const outputs: Array<{ type: string; content: string; metadata?: Record<string, unknown> }> = [];
      adapter.on('output', (output: { type: string; content: string; metadata?: Record<string, unknown> }) => {
        outputs.push(output);
      });
      return outputs;
    }

    it('interrupts, observes compaction, and continues once without replaying the original message', async () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      const { order, turnInputs, turnChannels } = installSyntheticCostClient(adapter, {
        requestSharedRecovery: true,
      });
      const completions: string[] = [];
      adapter.on('complete', (response: { content: string }) => completions.push(response.content));

      await (adapter as unknown as {
        appServerSendMessageInner(message: string): Promise<void>;
      }).appServerSendMessageInner('Original expensive task');

      expect(order).toEqual([
        'turn/start',
        'turn/interrupt',
        'thread/compact/start',
        'thread/goal/get',
        'thread/inject_items',
        'turn/start',
      ]);
      // LT-657: the user's task stays user input; Harness's continuation after
      // compaction is a developer item, never a user message.
      expect(turnChannels).toEqual(['user', 'developer']);
      expect(turnInputs).toHaveLength(2);
      expect(turnInputs[0]).toBe('Original expensive task');
      expect(turnInputs[1]).toMatch(/continue the interrupted task/i);
      expect(turnInputs[1]).not.toContain('Original expensive task');
      expect(completions).toEqual(['Continued safely']);
    });

    it('retains busy status from controlled compaction through the same-thread continuation', async () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      const { turnInputs } = installSyntheticCostClient(adapter, {
        requestSharedRecovery: true,
        compactionSignal: 'context-item',
      });
      (adapter as unknown as { isSpawned: boolean }).isSpawned = true;
      const statuses: string[] = [];
      adapter.on('status', (status: string) => statuses.push(status));

      await (adapter as unknown as {
        sendInputImpl(message: string): Promise<void>;
      }).sendInputImpl('Original expensive task');

      expect(turnInputs).toHaveLength(2);
      expect(turnInputs[1]).toMatch(/continue the interrupted task/i);
      expect(statuses).toEqual(['busy', 'busy', 'idle']);
    });

    it('confirms compaction from the contextCompaction item current Codex builds send instead of thread/compacted', async () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      const { order, turnInputs } = installSyntheticCostClient(adapter, {
        requestSharedRecovery: true,
        compactionSignal: 'context-item',
      });
      const completions: string[] = [];
      const pauses: unknown[] = [];
      adapter.on('complete', (response: { content: string }) => completions.push(response.content));
      adapter.on('output', (output: { metadata?: Record<string, unknown> }) => {
        if (output.metadata?.['contextCostRecoveryPaused']) pauses.push(output);
      });

      await (adapter as unknown as {
        appServerSendMessageInner(message: string): Promise<void>;
      }).appServerSendMessageInner('Original expensive task');

      expect(pauses).toEqual([]);
      expect(order).toEqual(['turn/start', 'turn/interrupt', 'thread/compact/start', 'thread/goal/get', 'thread/inject_items', 'turn/start']);
      expect(turnInputs[1]).toMatch(/continue the interrupted task/i);
      expect(completions).toEqual(['Continued safely']);
      expect(adapter.nativeCompactionKnownUnsupported()).toBe(false);
    });

    // 2026-09-24: a controlled-recovery compaction took 565s live. The old 180s
    // running window paused the session six minutes before Codex finished.
    it('keeps waiting on a slow provider compaction, proves liveness, and then continues', async () => {
      vi.useFakeTimers();
      try {
        const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
        const { order, turnInputs, finishCompaction } = installSyntheticCostClient(adapter, {
          requestSharedRecovery: true,
          compactionSignal: 'held',
        });
        const outputs = collectRecoveryOutputs(adapter);
        let heartbeats = 0;
        adapter.on('heartbeat', () => { heartbeats += 1; });

        const send = (adapter as unknown as {
          appServerSendMessageInner(message: string): Promise<void>;
        }).appServerSendMessageInner('Original expensive task');
        let settled = false;
        void send.then(() => { settled = true; }, () => { settled = true; });

        await vi.advanceTimersByTimeAsync(0);
        const heartbeatsAtStart = heartbeats;
        await vi.advanceTimersByTimeAsync(565_000);
        expect(settled).toBe(false);
        // Liveness keeps flowing so the stuck detector never restarts a compacting session.
        expect(heartbeats - heartbeatsAtStart).toBeGreaterThanOrEqual(30);

        finishCompaction('completed');
        await vi.advanceTimersByTimeAsync(0);
        await send;

        expect(order).toEqual(['turn/start', 'turn/interrupt', 'thread/compact/start', 'thread/goal/get', 'thread/inject_items', 'turn/start']);
        expect(turnInputs[1]).toMatch(/continue the interrupted task/i);
        expect(outputs.filter((output) => output.metadata?.['contextCostRecoveryPaused'])).toEqual([]);

        // Liveness stops with the compaction.
        const heartbeatsAtEnd = heartbeats;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(heartbeats).toBe(heartbeatsAtEnd);
      } finally {
        vi.useRealTimers();
      }
    });

    it('pauses at once, with one notice, when the provider ends the compaction without completing it', async () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      const { order, finishCompaction } = installSyntheticCostClient(adapter, {
        requestSharedRecovery: true,
        compactionSignal: 'held',
      });
      (adapter as unknown as { isSpawned: boolean }).isSpawned = true;
      const outputs = collectRecoveryOutputs(adapter);
      const statuses: string[] = [];
      adapter.on('status', (status: string) => statuses.push(status));

      const send = (adapter as unknown as {
        sendInputImpl(message: string): Promise<void>;
      }).sendInputImpl('Original expensive task');
      await vi.waitFor(() => expect(order).toContain('thread/compact/start'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      finishCompaction('failed');

      const error = await send.then(() => null, (caught: unknown) => caught);
      expect((error as Error | null)?.message).toMatch(/couldn't confirm Codex shortened its conversation/);
      expect(order).toEqual(['turn/start', 'turn/interrupt', 'thread/compact/start']);
      // The controller's system notice is the only transcript entry — no duplicate "Codex error:".
      expect(outputs.filter((output) => /couldn't confirm Codex shortened its conversation/.test(output.content)))
        .toEqual([expect.objectContaining({ type: 'system' })]);
      expect(statuses.at(-1)).toBe('idle');
    });

    it('lets the user stop a recovery that is waiting on the provider compaction', async () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      const { order, turnInputs, interruptedTurnIds } = installSyntheticCostClient(adapter, {
        requestSharedRecovery: true,
        compactionSignal: 'held',
      });
      const outputs = collectRecoveryOutputs(adapter);

      const send = (adapter as unknown as {
        appServerSendMessageInner(message: string): Promise<void>;
      }).appServerSendMessageInner('Original expensive task');
      await vi.waitFor(() => expect(order).toContain('thread/compact/start'));
      await new Promise((resolve) => setTimeout(resolve, 0));

      const result = adapter.interrupt();

      expect(result).toMatchObject({ status: 'accepted', turnId: 'compact-turn' });
      await expect(result.completion).resolves.toMatchObject({ status: 'interrupted', turnId: 'compact-turn' });
      await expect(send).resolves.toBeUndefined();
      expect(interruptedTurnIds).toEqual(['turn-1', 'compact-turn']);
      // Stopped means stopped: no continuation turn and no pause notice.
      expect(turnInputs).toHaveLength(1);
      expect(outputs.filter((output) => output.metadata?.['contextCostRecoveryPaused'])).toEqual([]);
    });

    it('does not claim a recovery-compaction stop when no recovery is waiting', () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      installSyntheticCostClient(adapter);
      (adapter as unknown as { ensureAppServerRuntimeAttached(): void }).ensureAppServerRuntimeAttached();

      expect(adapter.interrupt()).toMatchObject({ status: 'no-active-turn' });
    });

    // W6: ContextSafetyPolicy caps recoveries per user send. It can only do
    // that if the recovery continuation reports the same send as the original.
    it('keeps one context outer-send id across a recovery continuation and mints a new one per user send', async () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      const { client } = installSyntheticCostClient(adapter, { requestSharedRecovery: true });
      const request = vi.mocked(client.request);
      const synthetic = request.getMockImplementation()!;
      const idsAtTurnStart: (string | null)[] = [];
      request.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
        if (method === 'turn/start') idsAtTurnStart.push(adapter.getContextOuterSendId());
        return synthetic(method, params);
      });
      const send = (message: string) => (adapter as unknown as {
        appServerSendMessage(message: string): Promise<void>;
      }).appServerSendMessage(message);

      expect(adapter.getContextOuterSendId()).toBeNull();
      await send('Original expensive task');
      expect(idsAtTurnStart).toHaveLength(2);
      expect(idsAtTurnStart[0]).toEqual(expect.any(String));
      expect(idsAtTurnStart[1]).toBe(idsAtTurnStart[0]);

      await send('Next user send');
      expect(idsAtTurnStart).toHaveLength(3);
      expect(idsAtTurnStart[2]).toEqual(expect.any(String));
      expect(idsAtTurnStart[2]).not.toBe(idsAtTurnStart[0]);
    });

    it('keeps the context outer-send id when the input-cap recovery re-sends the same message', async () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      const { client } = installSyntheticCostClient(adapter, { completeInsteadOfInterrupt: true });
      const request = vi.mocked(client.request);
      const synthetic = request.getMockImplementation()!;
      const idsAtTurnStart: (string | null)[] = [];
      let rejectedOnce = false;
      request.mockImplementation(async (method: string, params: Record<string, unknown> = {}) => {
        if (method === 'turn/start') {
          idsAtTurnStart.push(adapter.getContextOuterSendId());
          if (!rejectedOnce) {
            rejectedOnce = true;
            throw new Error('Input exceeds the maximum length of 1048576 characters');
          }
        }
        return synthetic(method, params);
      });
      const internals = adapter as unknown as {
        appServerSendMessage(message: string): Promise<void>;
        compactContext(): Promise<boolean>;
      };
      vi.spyOn(internals, 'compactContext').mockResolvedValue(true);

      await internals.appServerSendMessage('Huge task');

      expect(idsAtTurnStart).toHaveLength(2);
      expect(idsAtTurnStart[0]).toEqual(expect.any(String));
      expect(idsAtTurnStart[1]).toBe(idsAtTurnStart[0]);
    });

    it('reports a steer with no live turn as skipped, not as a failed action', async () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      await expect(adapter.executeContextAction('steer-turn')).resolves.toEqual({
        proof: 'none',
        skipped: 'turn-not-active',
      });
    });

    it('reports cost telemetry without independently warning or interrupting at 2x', () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      const interrupt = vi.spyOn(adapter, 'interrupt');
      const outputs: Array<{ metadata?: Record<string, unknown> }> = [];
      adapter.on('output', (output: { metadata?: Record<string, unknown> }) => outputs.push(output));
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): unknown;
        handleTurnNotification(state: unknown, notification: { method: string; params: Record<string, unknown> }): void;
      };
      const state = internals.createTurnCaptureState('thread-1');
      const usageNotification = (cumulativeTokens: number) => ({
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'thread-1',
          tokenUsage: {
            last: { totalTokens: 50 },
            total: { totalTokens: cumulativeTokens },
            modelContextWindow: 100,
          },
        },
      });

      internals.handleTurnNotification(state, usageNotification(200));
      internals.handleTurnNotification(state, usageNotification(300));

      expect(outputs.filter((output) => output.metadata?.['contextCostWarning'])).toHaveLength(0);
      expect(interrupt).not.toHaveBeenCalled();
    });

    it('keeps a normal completion when it wins the interrupt race', async () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      const { order, turnInputs } = installSyntheticCostClient(adapter, { completeInsteadOfInterrupt: true });

      await (adapter as unknown as {
        appServerSendMessageInner(message: string): Promise<void>;
      }).appServerSendMessageInner('Task that finishes at the threshold');

      expect(order).not.toContain('thread/compact/start');
      expect(turnInputs).toEqual(['Task that finishes at the threshold']);
    });

    it('pauses without continuation when compaction cannot be proved', async () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      const { turnInputs } = installSyntheticCostClient(adapter, {
        requestSharedRecovery: true,
      });
      vi.spyOn(
        (adapter as unknown as { contextCostController: { compactContext(timeoutMs: number): Promise<boolean> } }).contextCostController,
        'compactContext',
      ).mockResolvedValue(false);

      await expect((adapter as unknown as {
        appServerSendMessageInner(message: string): Promise<void>;
      }).appServerSendMessageInner('Task that must pause')).rejects.toThrow(/Harness paused the task/i);

      expect(turnInputs).toEqual(['Task that must pause']);
    });

    it('never restores adapter-owned thresholds when the legacy flag is disabled', () => {
      const adapter = new CodexCliAdapter();
      const interrupt = vi.spyOn(adapter, 'interrupt');
      const outputs: Array<{ metadata?: Record<string, unknown> }> = [];
      adapter.on('output', (output: { metadata?: Record<string, unknown> }) => outputs.push(output));
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): unknown;
        handleTurnNotification(state: unknown, notification: { method: string; params: Record<string, unknown> }): void;
      };
      const state = internals.createTurnCaptureState('thread-1');

      internals.handleTurnNotification(state, {
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'thread-1',
          tokenUsage: {
            last: { totalTokens: 90 },
            total: { totalTokens: 800 },
            modelContextWindow: 100,
          },
        },
      });

      expect(interrupt).not.toHaveBeenCalled();
      expect(outputs.filter((output) => output.metadata?.['contextCostWarning'])).toEqual([]);
    });

    it('leaves the recovery ceiling to the shared policy instead of rejecting locally', async () => {
      const adapter = new CodexCliAdapter({ contextCostGovernorEnabled: true });
      const { turnInputs } = installSyntheticCostClient(adapter, {
        requestSharedRecovery: true,
      });
      const compact = vi.spyOn(
        (adapter as unknown as { contextCostController: { compactContext(timeoutMs: number): Promise<boolean> } }).contextCostController,
        'compactContext',
      );

      await expect((adapter as unknown as {
        appServerSendMessageInner(message: string, attachments?: unknown, recoveryCount?: number): Promise<void>;
      }).appServerSendMessageInner('Task at recovery ceiling', undefined, 3)).resolves.toBeUndefined();

      expect(compact).toHaveBeenCalledOnce();
      expect(turnInputs).toHaveLength(2);
      expect(turnInputs[0]).toBe('Task at recovery ceiling');
      expect(turnInputs[1]).toMatch(/continue the interrupted task/i);
    });
  });

  describe('dual-mode configuration', () => {
    it('reports app-server transport liveness and its direct child PID', () => {
      const adapter = new CodexCliAdapter();
      const client = {
        getPid: vi.fn(() => 43_210),
        isRunning: vi.fn(() => true),
      };
      (adapter as unknown as { isSpawned: boolean }).isSpawned = true;
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
      (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;

      expect(adapter.isRunning()).toBe(true);
      expect(adapter.getPid()).toBe(43_210);
    });

    it('does not expose a stale app-server PID after the transport exits', () => {
      const adapter = new CodexCliAdapter();
      const client = {
        getPid: vi.fn(() => 43_210),
        isRunning: vi.fn(() => false),
      };
      (adapter as unknown as { isSpawned: boolean }).isSpawned = true;
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
      (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;

      expect(adapter.isRunning()).toBe(false);
      expect(adapter.getPid()).toBeNull();
    });

    it('reports supportsNativeCompaction=false when not in app-server mode', () => {
      const adapter = new CodexCliAdapter();
      expect(adapter.getRuntimeCapabilities().supportsNativeCompaction).toBe(false);
      expect(adapter.getRuntimeCapabilities().selfManagedAutoCompaction).toBe(false);
    });

    it('reports app-server native compaction and leaves automatic compaction to Codex', () => {
      const adapter = new CodexCliAdapter();
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;

      expect(adapter.getRuntimeCapabilities()).toMatchObject({
        supportsNativeCompaction: true,
        selfManagedAutoCompaction: true,
      });
    });

    it('falls back to exec mode when app-server is not available', async () => {
      const adapter = new CodexCliAdapter();
      vi.spyOn(adapter, 'checkStatus').mockResolvedValue({
        available: true,
        authenticated: true,
        path: 'codex',
        version: '0.107.0',
        metadata: { appServerAvailable: false },
      });

      await adapter.spawn();

      expect(adapter.isAppServerMode()).toBe(false);
      expect(adapter.getRuntimeCapabilities().supportsNativeCompaction).toBe(false);
    });

    it('spawn prepares a session-isolated CODEX_HOME so rollouts stay out of ~/.codex', async () => {
      const { mkdirSync, readlinkSync, rmSync, writeFileSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');
      const sandboxHome = join(tmpdir(), `codex-adapter-home-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      mkdirSync(join(sandboxHome, '.codex'), { recursive: true });
      writeFileSync(join(sandboxHome, '.codex', 'config.toml'), 'model = "gpt-5.3-codex"', 'utf-8');
      const originalHome = process.env['HOME'];
      process.env['HOME'] = sandboxHome;

      const adapter = new CodexCliAdapter();
      try {
        vi.spyOn(adapter, 'checkStatus').mockResolvedValue({
          available: true,
          authenticated: true,
          path: 'codex',
          version: '0.107.0',
          metadata: { appServerAvailable: false },
        });

        await adapter.spawn();

        const codexHome = (adapter as unknown as { config: { env?: Record<string, string> } }).config.env?.['CODEX_HOME'];
        expect(codexHome).toBeTruthy();
        expect(readlinkSync(join(codexHome!, 'sessions'))).toBe(
          join(sandboxHome, '.ai-orchestrator', 'codex', 'sessions'),
        );
      } finally {
        (adapter as unknown as { cleanupCodexHome(): void }).cleanupCodexHome();
        process.env['HOME'] = originalHome;
        rmSync(sandboxHome, { recursive: true, force: true });
      }
    });

    it('prepares its own CODEX_HOME for a Linear run session even when one is already set', async () => {
      const prepare = vi.spyOn(CodexHomeManager.prototype, 'prepareMcpFreeHome').mockReturnValue(null);
      const adapter = new CodexCliAdapter({ env: { CODEX_HOME: '/tmp/already-set-codex-home' }, dropLinearServers: true });
      vi.spyOn(adapter, 'checkStatus').mockResolvedValue({
        available: true,
        authenticated: true,
        path: 'codex',
        version: '0.107.0',
        metadata: { appServerAvailable: false },
      });

      await expect(adapter.spawn()).rejects.toThrow('isolated CODEX_HOME');
      expect(prepare).toHaveBeenCalled();
    });

    it('aborts spawn when an isolated CODEX_HOME cannot be prepared', async () => {
      vi.spyOn(CodexHomeManager.prototype, 'prepareMcpFreeHome').mockReturnValue(null);
      const adapter = new CodexCliAdapter();
      vi.spyOn(adapter, 'checkStatus').mockResolvedValue({
        available: true,
        authenticated: true,
        path: 'codex',
        version: '0.107.0',
        metadata: { appServerAvailable: false },
      });

      await expect(adapter.spawn()).rejects.toThrow('isolated CODEX_HOME');
    });

    it('names why the isolated CODEX_HOME could not be prepared', async () => {
      vi.spyOn(CodexHomeManager.prototype, 'prepareMcpFreeHome').mockImplementation(function (this: CodexHomeManager) {
        this.lastFailure = 'The Codex live-test overlay may only define [mcp_servers.<name>] tables (found "model")';
        return null;
      });
      const adapter = new CodexCliAdapter();
      vi.spyOn(adapter, 'checkStatus').mockResolvedValue({
        available: true,
        authenticated: true,
        path: 'codex',
        version: '0.107.0',
        metadata: { appServerAvailable: false },
      });

      await expect(adapter.spawn()).rejects.toThrow('live-test overlay may only define [mcp_servers.<name>] tables');
    });
  });

  describe('new config options', () => {
    it('compactContext returns false when not in app-server mode', async () => {
      const adapter = new CodexCliAdapter();
      const result = await adapter.compactContext();
      expect(result).toBe(false);
    });
  });

  describe('timeout configuration', () => {
    it('uses the configured long-turn timeout for exec-mode follow-up turns', async () => {
      const adapter = new CodexCliAdapter({ timeout: 900_000, workingDir: '/tmp/project' });
      (adapter as unknown as { hasCompletedExecTurn: boolean }).hasCompletedExecTurn = true;

      const executeSpy = vi.spyOn(
        adapter as unknown as {
          executePreparedMessage(
            message: { content: string; role: 'user' },
            options: { timeoutMs: number; phase: 'startup' | 'turn' }
          ): Promise<{
            code: number | null;
            diagnostics: { fatal: boolean }[];
            raw: string;
            response: { content: string; id: string; metadata: Record<string, unknown>; role: 'assistant' };
          }>;
        },
        'executePreparedMessage'
      ).mockResolvedValue({
        code: 0,
        diagnostics: [],
        raw: '',
        response: {
          id: 'resp-long-turn',
          role: 'assistant',
          content: 'done',
          metadata: {},
        },
      });

      await adapter.sendMessage({ role: 'user', content: 'Investigate this deeply' });

      expect(executeSpy).toHaveBeenCalledWith(
        expect.objectContaining({ content: 'Investigate this deeply', role: 'user' }),
        { timeoutMs: 900_000, phase: 'turn' },
        undefined
      );
    });

    it('treats the configured timeout as a total deadline and caps idle budgets by it', () => {
      const internals = (a: CodexCliAdapter) => a as unknown as {
        resolveDeadlineMs(): number | null;
        resolveTurnIdleTimeoutMs(): number;
        resolveNotificationIdleTimeoutMs(turnEstablished: boolean): number;
      };

      // Review-style config (120s): the deadline is the configured total; the
      // exec idle budget is the built-in turn constant capped by the deadline
      // (codex's bursty output must NOT be killed for 120s of mid-work silence
      // unless that also exhausts the total budget).
      const review = internals(new CodexCliAdapter({ timeout: 120_000 }));
      expect(review.resolveDeadlineMs()).toBe(120_000);
      expect(review.resolveTurnIdleTimeoutMs()).toBe(120_000);
      expect(review.resolveNotificationIdleTimeoutMs(false)).toBe(90_000);
      expect(review.resolveNotificationIdleTimeoutMs(true)).toBe(120_000);

      // Loop-style config (30 min): idle budgets stay at the built-in
      // constants — the configured timeout no longer inflates them.
      const loop = internals(new CodexCliAdapter({ timeout: 1_800_000 }));
      expect(loop.resolveDeadlineMs()).toBe(1_800_000);
      expect(loop.resolveTurnIdleTimeoutMs()).toBe(900_000);
      expect(loop.resolveNotificationIdleTimeoutMs(false)).toBe(90_000);
      expect(loop.resolveNotificationIdleTimeoutMs(true)).toBe(900_000);

      // Tiny deadline: no idle budget may exceed the total deadline — a 30s
      // budget must not wait 60s/90s of silence to report.
      const tiny = internals(new CodexCliAdapter({ timeout: 30_000 }));
      expect(tiny.resolveTurnIdleTimeoutMs()).toBe(30_000);
      expect(tiny.resolveNotificationIdleTimeoutMs(false)).toBe(30_000);
      expect(tiny.resolveNotificationIdleTimeoutMs(true)).toBe(30_000);

      // Unset / invalid configs (every interactive session) have no total
      // deadline — a long, still-productive turn must not be killed at 15
      // minutes. Idle budgets stay at the built-in constants.
      const unset = internals(new CodexCliAdapter());
      expect(unset.resolveDeadlineMs()).toBeNull();
      expect(unset.resolveTurnIdleTimeoutMs()).toBe(900_000);
      expect(unset.resolveNotificationIdleTimeoutMs(false)).toBe(90_000);
      expect(unset.resolveNotificationIdleTimeoutMs(true)).toBe(900_000);
      expect(internals(new CodexCliAdapter({ timeout: 0 })).resolveDeadlineMs()).toBeNull();
      expect(internals(new CodexCliAdapter({ timeout: Number.NaN })).resolveDeadlineMs()).toBeNull();
    });
  });

  describe('app-server assistant streaming', () => {
    it('emits correlation-safe command and file telemetry with truthful phases', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): unknown;
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const state = internals.createTurnCaptureState('thread-1');
      const outputs: Array<{
        content: string;
        metadata?: Record<string, unknown>;
        type: string;
      }> = [];
      adapter.on('output', (output) => outputs.push(output as typeof outputs[number]));

      for (const notification of [
        {
          method: 'item/started',
          params: {
            threadId: 'thread-1',
            item: { id: 'cmd-1', type: 'commandExecution', command: 'npm run test:quiet' },
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'thread-1',
            item: {
              id: 'cmd-1',
              type: 'commandExecution',
              command: 'npm run test:quiet',
              aggregatedOutput: '',
              exitCode: 0,
            },
          },
        },
        {
          method: 'item/started',
          params: {
            threadId: 'thread-1',
            item: { id: 'edit-1', type: 'fileChange', path: 'src/main/example.ts' },
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'thread-1',
            item: { id: 'edit-1', type: 'fileChange', path: 'src/main/example.ts', changeType: 'modified' },
          },
        },
      ]) {
        internals.handleTurnNotification(state, notification);
      }

      expect(outputs).toHaveLength(4);
      expect(outputs[0]).toMatchObject({
        type: 'tool_use',
        metadata: {
          id: 'cmd-1',
          name: 'Bash',
          input: { command: 'npm run test:quiet' },
          phase: 'verifying',
        },
      });
      expect(outputs[1]).toMatchObject({
        type: 'tool_result',
        metadata: { id: 'cmd-1', name: 'Bash', is_error: false },
      });
      expect(outputs[2]).toMatchObject({
        type: 'tool_use',
        metadata: {
          id: 'edit-1',
          name: 'Edit',
          input: { file_path: 'src/main/example.ts' },
          phase: 'editing',
        },
      });
      expect(outputs[3]).toMatchObject({
        type: 'tool_result',
        metadata: { id: 'edit-1', name: 'Edit', is_error: false },
      });
    });

    it('reports review-mode transitions without inventing an unresolved tool call', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): unknown;
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const state = internals.createTurnCaptureState('thread-1');
      const outputs: Array<{ type: string; metadata?: Record<string, unknown> }> = [];
      const capture = createLoopInvocationCapture({ workspaceDir: '/workspace/project' });
      const detach = attachInvocationActivity(adapter as unknown as CliAdapter, capture.recordActivity);
      adapter.on('output', (output) => outputs.push(output as typeof outputs[number]));

      internals.handleTurnNotification(state, {
        method: 'item/started',
        params: {
          threadId: 'thread-1',
          item: { id: 'review-enter-1', type: 'enteredReviewMode', review: 'fresh review' },
        },
      });
      internals.handleTurnNotification(state, {
        method: 'item/completed',
        params: {
          threadId: 'thread-1',
          item: { id: 'review-exit-1', type: 'exitedReviewMode', review: 'review passed' },
        },
      });
      detach();

      expect(outputs).toEqual([
        expect.objectContaining({ type: 'system', metadata: { phase: 'reviewing' } }),
        expect.objectContaining({ type: 'system', metadata: { phase: 'reviewing' } }),
      ]);
      expect(capture.finalize()).toMatchObject({
        unresolvedToolCalls: false,
        toolCalls: [],
      });
    });

    it('preserves every native file-change path in end-to-end tool hashing', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): unknown;
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const state = internals.createTurnCaptureState('thread-1');
      const capture = createLoopInvocationCapture({ workspaceDir: '/workspace/project' });
      const detach = attachInvocationActivity(adapter as unknown as CliAdapter, capture.recordActivity);

      for (const item of [
        {
          id: 'edit-multi-1',
          type: 'fileChange',
          changes: [
            { path: 'src/shared.ts', kind: { type: 'update', move_path: null }, diff: '@@ shared a' },
            { path: 'src/a.ts', kind: { type: 'add' }, diff: '+a' },
          ],
        },
        {
          id: 'edit-multi-2',
          type: 'fileChange',
          changes: [
            { path: 'src/shared.ts', kind: { type: 'update', move_path: null }, diff: '@@ shared b' },
            { path: 'src/b.ts', kind: { type: 'add' }, diff: '+b' },
          ],
        },
        {
          id: 'edit-camel-add',
          type: 'fileChange',
          changes: [{ path: 'src/same.ts', kind: { type: 'add' }, diff: '+same' }],
        },
        {
          id: 'edit-camel-delete',
          type: 'fileChange',
          changes: [{ path: 'src/same.ts', kind: { type: 'delete' }, diff: '-same' }],
        },
        { id: 'edit-snake-1', type: 'file_change', path: 'src/same.ts', change_type: 'add' },
        { id: 'edit-snake-2', type: 'file_change', path: 'src/same.ts', change_type: 'delete' },
      ]) {
        internals.handleTurnNotification(state, {
          method: 'item/started',
          params: { threadId: 'thread-1', item },
        });
      }
      detach();

      const [first, second, camelAdd, camelDelete, snakeAdd, snakeDelete] = capture.finalize().toolCalls;
      expect(first.argsHash).not.toBe(second.argsHash);
      expect(camelAdd.argsHash).not.toBe(camelDelete.argsHash);
      expect(snakeAdd.argsHash).not.toBe(snakeDelete.argsHash);
    });

    it('maps every native failed or declined tool status to an unsuccessful result', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): unknown;
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const state = internals.createTurnCaptureState('thread-1');
      const capture = createLoopInvocationCapture({ workspaceDir: '/workspace/project' });
      const detach = attachInvocationActivity(adapter as unknown as CliAdapter, capture.recordActivity);

      for (const notification of [
        {
          method: 'item/started',
          params: {
            threadId: 'thread-1',
            item: { id: 'cmd-declined', type: 'commandExecution', command: 'npm test', status: 'inProgress' },
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'thread-1',
            item: {
              id: 'cmd-declined',
              type: 'commandExecution',
              command: 'npm test',
              status: 'declined',
              aggregatedOutput: null,
              exitCode: null,
            },
          },
        },
        {
          method: 'item/started',
          params: {
            threadId: 'thread-1',
            item: {
              id: 'edit-failed',
              type: 'fileChange',
              status: 'inProgress',
              changes: [{ path: 'src/app.ts', kind: { type: 'update', move_path: null }, diff: '@@ broken' }],
            },
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'thread-1',
            item: {
              id: 'edit-failed',
              type: 'fileChange',
              status: 'failed',
              changes: [{ path: 'src/app.ts', kind: { type: 'update', move_path: null }, diff: '@@ broken' }],
            },
          },
        },
        {
          method: 'item/started',
          params: {
            threadId: 'thread-1',
            item: {
              id: 'mcp-failed',
              type: 'mcpToolCall',
              server: 'docs',
              tool: 'lookup',
              status: 'inProgress',
              arguments: { query: 'loop status' },
            },
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'thread-1',
            item: {
              id: 'mcp-failed',
              type: 'mcpToolCall',
              server: 'docs',
              tool: 'lookup',
              status: 'failed',
              arguments: { query: 'loop status' },
            },
          },
        },
        {
          method: 'item/started',
          params: {
            threadId: 'thread-1',
            item: {
              id: 'dynamic-failed',
              type: 'dynamicToolCall',
              tool: 'render',
              status: 'inProgress',
              arguments: { format: 'svg' },
            },
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'thread-1',
            item: {
              id: 'dynamic-failed',
              type: 'dynamicToolCall',
              tool: 'render',
              status: 'failed',
              arguments: { format: 'svg' },
            },
          },
        },
        {
          method: 'item/started',
          params: {
            threadId: 'thread-1',
            item: {
              id: 'collab-failed',
              type: 'collabAgentToolCall',
              tool: 'spawnAgent',
              status: 'inProgress',
              receiverThreadIds: [],
            },
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId: 'thread-1',
            item: {
              id: 'collab-failed',
              type: 'collabAgentToolCall',
              tool: 'spawnAgent',
              status: 'failed',
              receiverThreadIds: [],
            },
          },
        },
      ]) {
        internals.handleTurnNotification(state, notification);
      }
      detach();

      expect(capture.finalize().toolCalls).toEqual([
        expect.objectContaining({ toolName: 'Bash', success: false }),
        expect.objectContaining({ toolName: 'Edit', success: false }),
        expect.objectContaining({ toolName: 'lookup', success: false }),
        expect.objectContaining({ toolName: 'render', success: false }),
        expect.objectContaining({ toolName: 'Task', success: false }),
      ]);
    });

    it('leaves provider-notification heartbeat ownership to the app-server runtime', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): unknown;
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const heartbeat = vi.fn();
      adapter.on('heartbeat', heartbeat);

      internals.handleTurnNotification(
        internals.createTurnCaptureState('thread-1'),
        {
          method: 'item/reasoning/summaryTextDelta',
          params: { threadId: 'thread-1', turnId: 'turn-1', delta: 'still reasoning' },
        },
      );

      expect(heartbeat).not.toHaveBeenCalled();
    });

    it('keeps retrying app-server error notifications as warnings instead of poisoning the turn', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): {
          error: unknown;
        };
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const state = internals.createTurnCaptureState('thread-1');

      internals.handleTurnNotification(state, {
        method: 'error',
        params: {
          error: { message: 'Reconnecting... 3/5' },
          willRetry: true,
          codex_error_info: {
            responseStreamDisconnected: { httpStatusCode: null },
          },
        },
      });

      expect(state.error).toBeNull();
    });

    it('keeps cached context usage as estimated when Codex reports native thread compaction', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): unknown;
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const state = internals.createTurnCaptureState('thread-1');
      const contextEvents: {
        cumulativeTokens?: number;
        isEstimated?: boolean;
        percentage: number;
        total: number;
        used: number;
      }[] = [];

      adapter.on('context', (usage) => contextEvents.push(usage));

      internals.handleTurnNotification(state, {
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'thread-1',
          tokenUsage: {
            modelContextWindow: 200_000,
            last: { totalTokens: 188_000 },
            total: { totalTokens: 500_000 },
          },
        },
      });
      internals.handleTurnNotification(state, {
        method: 'thread/compacted',
        params: { threadId: 'thread-1' },
      });

      expect(contextEvents).toHaveLength(2);
      expect(contextEvents[0]).toMatchObject({
        used: 188_000,
        total: 200_000,
        percentage: 94,
        cumulativeTokens: 500_000,
      });
      expect(contextEvents[1]).toMatchObject({
        used: 188_000,
        total: 200_000,
        percentage: 94,
        cumulativeTokens: 500_000,
        isEstimated: true,
      });
    });

    it('maps camelCase incident usage fields to current occupancy and cumulative processing', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): unknown;
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const state = internals.createTurnCaptureState('thread-1');
      const contextEvents: { cumulativeTokens?: number; percentage: number; total: number; used: number }[] = [];
      adapter.on('context', (usage) => contextEvents.push(usage));

      internals.handleTurnNotification(state, {
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'thread-1',
          tokenUsage: {
            last: {
              totalTokens: 242_865,
              inputTokens: 242_356,
              cachedInputTokens: 241_408,
              outputTokens: 509,
              reasoningOutputTokens: 301,
            },
            total: {
              totalTokens: 18_910_442,
              inputTokens: 18_885_729,
              cachedInputTokens: 18_555_136,
              outputTokens: 24_713,
              reasoningOutputTokens: 10_153,
            },
            modelContextWindow: 258_400,
          },
        },
      });

      expect(contextEvents).toHaveLength(1);
      expect(contextEvents[0]).toMatchObject({
        used: 242_865,
        total: 258_400,
        cumulativeTokens: 18_910_442,
      });
      expect(contextEvents[0].percentage).toBeCloseTo(93.9880, 4);
    });

    it('maps snake_case incident usage fields to current occupancy and cumulative processing', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): unknown;
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const state = internals.createTurnCaptureState('thread-1');
      const contextEvents: { cumulativeTokens?: number; percentage: number; total: number; used: number }[] = [];
      adapter.on('context', (usage) => contextEvents.push(usage));

      internals.handleTurnNotification(state, {
        method: 'thread/tokenUsage/updated',
        params: {
          threadId: 'thread-1',
          token_usage: {
            last_token_usage: {
              total_tokens: 242_865,
              input_tokens: 242_356,
              cached_input_tokens: 241_408,
              output_tokens: 509,
              reasoning_output_tokens: 301,
            },
            total_token_usage: {
              total_tokens: 18_910_442,
              input_tokens: 18_885_729,
              cached_input_tokens: 18_555_136,
              output_tokens: 24_713,
              reasoning_output_tokens: 10_153,
            },
            model_context_window: 258_400,
          },
        },
      });

      expect(contextEvents).toHaveLength(1);
      expect(contextEvents[0]).toMatchObject({
        used: 242_865,
        total: 258_400,
        cumulativeTokens: 18_910_442,
      });
      expect(contextEvents[0].percentage).toBeCloseTo(93.9880, 4);
    });

    it('emits assistant deltas with a stable id and reconciles the final item', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): {
          turnId: string | null;
          lastAgentMessage: string;
          finalAgentOutputId: string | null;
        };
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const state = internals.createTurnCaptureState('thread-1');
      state.turnId = 'turn-1';
      const outputs: {
        id: string;
        content: string;
        metadata?: Record<string, unknown>;
        type: string;
      }[] = [];

      adapter.on('output', (message) => outputs.push(message as typeof outputs[number]));

      internals.handleTurnNotification(state, {
        method: 'item/agentMessage/delta',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          itemId: 'item-1',
          delta: 'Hello ',
        },
      });
      internals.handleTurnNotification(state, {
        method: 'item/completed',
        params: {
          threadId: 'thread-1',
          item: {
            id: 'item-1',
            type: 'agentMessage',
            text: 'Hello world',
          },
        },
      });

      expect(outputs).toHaveLength(2);
      expect(outputs[0]).toMatchObject({
        type: 'assistant',
        content: 'Hello ',
        metadata: {
          streaming: true,
          accumulatedContent: 'Hello ',
          turnId: 'turn-1',
        },
      });
      expect(outputs[1]).toMatchObject({
        type: 'assistant',
        content: 'world',
        metadata: {
          streaming: true,
          accumulatedContent: 'Hello world',
          turnId: 'turn-1',
        },
      });
      expect(outputs[1].id).toBe(outputs[0].id);
      expect(state.lastAgentMessage).toBe('Hello world');
      expect(state.finalAgentOutputId).toBe(outputs[0].id);
    });

    it('tags a commentary message with its phase once item/completed resolves it', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): { turnId: string | null };
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const state = internals.createTurnCaptureState('thread-1');
      state.turnId = 'turn-1';
      const outputs: {
        id: string;
        content: string;
        metadata?: Record<string, unknown>;
      }[] = [];
      adapter.on('output', (message) => outputs.push(message as typeof outputs[number]));

      internals.handleTurnNotification(state, {
        method: 'item/agentMessage/delta',
        params: { threadId: 'thread-1', itemId: 'item-1', delta: 'Checking the Apple tab.' },
      });
      internals.handleTurnNotification(state, {
        method: 'item/completed',
        params: {
          threadId: 'thread-1',
          item: {
            id: 'item-1',
            type: 'agentMessage',
            text: 'Checking the Apple tab.',
            phase: 'commentary',
          },
        },
      });

      // The delta lands before the phase is known, so the phase arrives as a
      // second emit against the same output id rather than on the first frame.
      expect(outputs).toHaveLength(2);
      expect(outputs[0].metadata?.['messagePhase']).toBeUndefined();
      expect(outputs[1].id).toBe(outputs[0].id);
      expect(outputs[1]).toMatchObject({
        content: '',
        metadata: { messagePhase: 'commentary', accumulatedContent: 'Checking the Apple tab.' },
      });
    });

    it('leaves a final answer and a phase-less build untagged', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): { turnId: string | null };
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const outputs: { metadata?: Record<string, unknown> }[] = [];
      adapter.on('output', (message) => outputs.push(message as typeof outputs[number]));

      for (const [index, phase] of (['final_answer', undefined] as const).entries()) {
        const state = internals.createTurnCaptureState(`thread-${index}`);
        state.turnId = `turn-${index}`;
        internals.handleTurnNotification(state, {
          method: 'item/agentMessage/delta',
          params: { threadId: `thread-${index}`, itemId: `item-${index}`, delta: 'Done.' },
        });
        internals.handleTurnNotification(state, {
          method: 'item/completed',
          params: {
            threadId: `thread-${index}`,
            item: { id: `item-${index}`, type: 'agentMessage', text: 'Done.', ...(phase ? { phase } : {}) },
          },
        });
      }

      expect(outputs).toHaveLength(2);
      expect(outputs.every((output) => output.metadata?.['messagePhase'] === undefined)).toBe(true);
    });

    it('reconciles canonical turn-completed agent items when the streamed item id differs', () => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as {
        createTurnCaptureState(threadId: string): {
          completed: boolean;
          finalAgentOutputId: string | null;
          lastAgentMessage: string;
          turnId: string | null;
        };
        handleTurnNotification(
          state: unknown,
          notification: { method: string; params: Record<string, unknown> },
        ): void;
      };
      const state = internals.createTurnCaptureState('thread-1');
      state.turnId = 'turn-1';
      const outputs: {
        id: string;
        content: string;
        metadata?: Record<string, unknown>;
        type: string;
      }[] = [];
      const streamedPrefix = 'Moving messages into a database does not achieve that by itself, and I';
      const finalText = `${streamedPrefix} would keep the chat stream append-only.`;

      adapter.on('output', (message) => outputs.push(message as typeof outputs[number]));

      internals.handleTurnNotification(state, {
        method: 'item/agentMessage/delta',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          itemId: 'stream-item',
          delta: streamedPrefix,
        },
      });
      internals.handleTurnNotification(state, {
        method: 'turn/completed',
        params: {
          threadId: 'thread-1',
          turn: {
            id: 'turn-1',
            status: 'completed',
            items: [
              {
                id: 'final-item',
                type: 'agentMessage',
                phase: 'final_answer',
                text: finalText,
              },
            ],
          },
        },
      });

      expect(outputs).toHaveLength(2);
      expect(outputs[0]).toMatchObject({
        type: 'assistant',
        content: streamedPrefix,
        metadata: {
          streaming: true,
          accumulatedContent: streamedPrefix,
          turnId: 'turn-1',
        },
      });
      expect(outputs[1]).toMatchObject({
        type: 'assistant',
        content: ' would keep the chat stream append-only.',
        metadata: {
          streaming: true,
          accumulatedContent: finalText,
          turnId: 'turn-1',
        },
      });
      expect(outputs[1].id).toBe(outputs[0].id);
      expect(state.completed).toBe(true);
      expect(state.lastAgentMessage).toBe(finalText);
      expect(state.finalAgentOutputId).toBe(outputs[0].id);
    });
  });

  describe('interrupt behavior', () => {
    it('returns already-idle (falls back to SIGINT) when not in app-server mode', () => {
      const adapter = new CodexCliAdapter();
      // No process running, so interrupt reports no active process.
      const result = adapter.interrupt();
      expect(result.status).toBe('already-idle');
    });

    it('routes an interrupt armed before turn/start through the scoped runtime', async () => {
      const adapter = new CodexCliAdapter();
      let releaseTurnStart!: () => void;
      const turnStartGate = new Promise<void>((resolve) => { releaseTurnStart = resolve; });
      const client = {
        notificationHandler: null as ((notification: SyntheticNotification) => void) | null,
        exitPromise: new Promise<void>(() => {}),
        request: vi.fn(async (method: string) => {
          if (method === 'turn/start') {
            await turnStartGate;
            return { turn: { id: 'turn-1', status: 'inProgress' } };
          }
          if (method === 'turn/interrupt') {
            client.notificationHandler?.({
              method: 'turn/completed',
              params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'interrupted' } },
            });
            return {};
          }
          throw new Error(`Unexpected RPC: ${method}`);
        }),
        subscribeNotifications: subscribeSyntheticNotification,
      };
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
      (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
      (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

      const capture = (adapter as unknown as { captureTurn(input: unknown[]): Promise<unknown> })
        .captureTurn([{ type: 'text', text: 'test', text_elements: [] }]);
      const result = adapter.interrupt();
      expect(result.status).toBe('accepted');
      expect(result.turnId).toBeUndefined();
      client.notificationHandler?.({
        method: 'turn/started',
        params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
      });
      releaseTurnStart();

      await expect(result.completion).resolves.toEqual({
        status: 'interrupted',
        turnId: 'turn-1',
      });
      await expect(capture).resolves.toMatchObject({ completed: true, turnId: 'turn-1' });
      expect(client.request).toHaveBeenCalledWith('turn/interrupt', {
        threadId: 'thread-1',
        turnId: 'turn-1',
      });
    });
  });

  describe('generated turn parameter contract', () => {
    it('sends reasoning effort through the generated effort field only', async () => {
      const adapter = new CodexCliAdapter({ reasoningEffort: 'high' });
      const client = createSyntheticTurnClient([
        {
          method: 'turn/started',
          params: { threadId: 'thread-1', turn: { id: 'turn-1' } },
        },
        {
          method: 'turn/completed',
          params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
        },
      ]);
      (adapter as unknown as { appServerClient: typeof client }).appServerClient = client;
      (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

      await (adapter as unknown as { captureTurn(input: unknown[]): Promise<unknown> })
        .captureTurn([{ type: 'text', text: 'test', text_elements: [] }]);

      expect(client.request).toHaveBeenCalledWith('turn/start', expect.objectContaining({
        effort: 'high',
      }));
      expect(client.request.mock.calls[0]?.[1]).not.toHaveProperty('reasoningEffort');
    });
  });

  describe('exec-mode liveness heartbeat', () => {
    it('emits synthetic heartbeats at the configured cadence while a silent codex child is running', async () => {
      const adapter = new CodexCliAdapter({ workingDir: '/tmp/project' });
      const spawnSpy = vi.spyOn(
        adapter as unknown as { spawnProcess(args: string[]): unknown },
        'spawnProcess'
      );
      const proc = createMockProcess();
      spawnSpy.mockReturnValueOnce(proc as unknown);

      const heartbeats: number[] = [];
      adapter.on('heartbeat', () => heartbeats.push(Date.now()));

      vi.useFakeTimers();
      try {
        const execPromise = (adapter as unknown as {
          executePreparedMessage(
            message: { content: string; role: 'user' },
            options: { timeoutMs: number; phase: 'startup' | 'turn' }
          ): Promise<unknown>;
        }).executePreparedMessage(
          { role: 'user', content: 'silent turn' },
          { timeoutMs: 120_000, phase: 'turn' }
        );

        // Advance past several heartbeat intervals with the mock child
        // producing NO stdout/stderr. Synthetic liveness should still
        // heartbeat at 15s cadence. 40s → at least 2 ticks.
        await vi.advanceTimersByTimeAsync(40_000);
        expect(heartbeats.length).toBeGreaterThanOrEqual(2);

        // Cleanly finish the turn so the promise resolves and timers clear.
        proc.stdout.end();
        proc.stderr.end();
        proc.emitClose(0, null);
        await vi.advanceTimersByTimeAsync(1);
        await execPromise.catch(() => {
          // We only care about the heartbeats, not the turn outcome.
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('stops synthetic heartbeats after the child exits', async () => {
      const adapter = new CodexCliAdapter({ workingDir: '/tmp/project' });
      const spawnSpy = vi.spyOn(
        adapter as unknown as { spawnProcess(args: string[]): unknown },
        'spawnProcess'
      );
      const proc = createMockProcess();
      spawnSpy.mockReturnValueOnce(proc as unknown);

      const heartbeats: number[] = [];
      adapter.on('heartbeat', () => heartbeats.push(Date.now()));

      vi.useFakeTimers();
      try {
        const execPromise = (adapter as unknown as {
          executePreparedMessage(
            message: { content: string; role: 'user' },
            options: { timeoutMs: number; phase: 'startup' | 'turn' }
          ): Promise<unknown>;
        }).executePreparedMessage(
          { role: 'user', content: 'short turn' },
          { timeoutMs: 120_000, phase: 'turn' }
        );

        // Fire one heartbeat, then close.
        await vi.advanceTimersByTimeAsync(16_000);
        const countAtClose = heartbeats.length;
        expect(countAtClose).toBeGreaterThanOrEqual(1);

        proc.stdout.end();
        proc.stderr.end();
        proc.emitClose(0, null);
        await execPromise.catch(() => { /* outcome not asserted */ });

        // Advance past multiple further heartbeat intervals — none should fire
        // because the interval was cleared on close.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(heartbeats.length).toBe(countAtClose);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('app-server init timeout', () => {
    it('falls back to exec mode when app-server init times out', async () => {
      const adapter = new CodexCliAdapter();

      // Mock checkStatus to report app-server available
      vi.spyOn(adapter, 'checkStatus').mockResolvedValue({
        available: true,
        metadata: { appServerAvailable: true },
      });

      // Mock initAppServerMode to hang forever (never resolve)
      vi.spyOn(
        adapter as unknown as { initAppServerMode(): Promise<void> },
        'initAppServerMode'
      ).mockReturnValue(new Promise<void>(() => {
        // Intentionally pending.
      }));

      // Mock Codex home preparation for exec fallback.
      vi.spyOn(
        adapter as unknown as { prepareCodexHome(): void },
        'prepareCodexHome'
      ).mockReturnValue(undefined);

      // Use fake timers to advance past the 30s timeout
      vi.useFakeTimers();
      const spawnPromise = adapter.spawn();
      await vi.advanceTimersByTimeAsync(31_000);
      const pid = await spawnPromise;
      vi.useRealTimers();

      expect(pid).toBeGreaterThan(0);
      expect((adapter as unknown as { useAppServer: boolean }).useAppServer).toBe(false);
    });
  });

  describe('enhanced checkStatus', () => {
    it('includes appServerAvailable in status metadata', async () => {
      const adapter = new CodexCliAdapter();
      const spawnSpy = vi.spyOn(adapter as unknown as { spawnProcess(args: string[]): unknown }, 'spawnProcess');

      const proc = createMockProcess();
      spawnSpy.mockReturnValueOnce(proc as unknown);

      setTimeout(() => {
        proc.stdout.write('codex 0.107.0\n');
        proc.emitClose(0, null);
      }, 0);

      const status = await adapter.checkStatus();
      // The metadata field should exist (appServerAvailable is determined separately)
      expect(status.available).toBe(true);
      expect(status).toHaveProperty('metadata');
    });
  });

  describe('sendInput failure recovery', () => {
    // Regression: in exec mode the child has already exited when sendInput
    // rejects — there is no persistent state to recover, so the adapter must
    // emit status='idle' (not 'error') so the renderer can auto-retry instead
    // of showing "restart the instance to send it."
    async function spawnExecAdapter(): Promise<CodexCliAdapter> {
      const adapter = new CodexCliAdapter();
      vi.spyOn(adapter, 'checkStatus').mockResolvedValue({
        available: true,
        authenticated: true,
        path: 'codex',
        version: '0.107.0',
        metadata: { appServerAvailable: false },
      });
      await adapter.spawn();
      return adapter;
    }

    function collectStatuses(adapter: CodexCliAdapter): string[] {
      const statuses: string[] = [];
      adapter.on('status', (status: string) => statuses.push(status));
      return statuses;
    }

    it('emits status=idle in exec mode after a transient HTTP 500 failure', async () => {
      const adapter = await spawnExecAdapter();
      vi.spyOn(adapter, 'sendMessage').mockRejectedValue(
        new Error('Codex exec failed: http 500 Internal Server Error')
      );

      const statuses = collectStatuses(adapter);
      await expect(adapter.sendInput('retry me')).rejects.toThrow(/http 500/i);

      // busy during the turn, idle after (not 'error')
      expect(statuses).toEqual(['busy', 'idle']);
    });

    it('emits status=idle in exec mode even for auth errors (the child has already exited)', async () => {
      const adapter = await spawnExecAdapter();
      vi.spyOn(adapter, 'sendMessage').mockRejectedValue(
        new Error('Codex exec failed: unauthorized')
      );

      const statuses = collectStatuses(adapter);
      await expect(adapter.sendInput('retry me')).rejects.toThrow(/unauthorized/i);

      // Exec mode is always recoverable — a fresh process spawns on the next
      // turn and will surface the auth error directly to the user.
      expect(statuses).toEqual(['busy', 'idle']);
    });

    it('emits status=idle in app-server mode for transient backend errors', async () => {
      const adapter = await spawnExecAdapter();
      // Flip the adapter into app-server mode and stub the RPC path.
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
      (adapter as unknown as { appServerClient: unknown }).appServerClient = {};
      vi.spyOn(
        adapter as unknown as { appServerSendMessage(m: string, a?: unknown): Promise<void> },
        'appServerSendMessage'
      ).mockRejectedValue(new Error('Codex error: connection reset by peer'));

      const statuses = collectStatuses(adapter);
      await expect(adapter.sendInput('retry me')).rejects.toThrow(/connection reset/i);

      expect(statuses).toEqual(['busy', 'idle']);
    });

    it('queues a second send until the first app-server turn completes', async () => {
      const adapter = await spawnExecAdapter();
      const client = createSyntheticTurnClient([]);
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
      (adapter as unknown as { appServerClient: SyntheticTurnClient }).appServerClient = client;
      (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

      const statuses = collectStatuses(adapter);
      const firstTurn = adapter.sendInput('first turn');
      await vi.waitFor(() => expect(client.request).toHaveBeenCalledTimes(1));

      const secondTurn = adapter.sendInput('second turn');
      await Promise.resolve();
      expect(client.request).toHaveBeenCalledTimes(1);
      expect(statuses).not.toContain('idle');
      expect(statuses.at(-1)).toBe('busy');

      client.notificationHandler?.({
        method: 'turn/completed',
        params: {
          threadId: 'thread-1',
          turn: { id: 'turn-1', status: 'completed' },
        },
      });
      await firstTurn;
      await vi.waitFor(() => expect(client.request).toHaveBeenCalledTimes(2));
      client.notificationHandler?.({
        method: 'turn/completed',
        params: {
          threadId: 'thread-1',
          turn: { id: 'turn-1', status: 'completed' },
        },
      });
      await secondTurn;
      expect(statuses).toEqual(['busy', 'idle', 'busy', 'idle']);
    });

    // Session x3po7817o: a consensus result waited 30 minutes for an
    // eight-hour parent turn to end and was never delivered.
    it('delivers an orchestration child ID into the running parent turn without waiting for it to end', async () => {
      const adapter = await spawnExecAdapter();
      const client = createSyntheticTurnClient([]);
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
      (adapter as unknown as { appServerClient: SyntheticTurnClient }).appServerClient = client;
      (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

      const firstTurn = adapter.sendInput('spawn a child');
      await vi.waitFor(() => expect(client.request).toHaveBeenCalledTimes(1));

      await adapter.sendOrchestrationResponse('Action: spawn_child\nchildId: child-42');
      expect(client.request).toHaveBeenCalledTimes(2);
      // LT-657: the orchestrator response (child results) reaches the parent as
      // a developer item, never as user input.
      expect(client.request.mock.calls[1]?.[0]).toBe('thread/inject_items');
      expect(client.request.mock.calls[1]?.[1]?.['items']).toEqual([
        expect.objectContaining({
          role: 'developer',
          content: [expect.objectContaining({ text: expect.stringContaining('child-42') })],
        }),
      ]);

      // A tool call finishing afterwards proves the parent sampled again with the item in view.
      client.notificationHandler?.({
        method: 'item/completed',
        params: { threadId: 'thread-1', turnId: 'turn-1', item: { id: 'command-1', type: 'commandExecution', exitCode: 0 } },
      });
      client.notificationHandler?.({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
      });
      await firstTurn;
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(client.request).toHaveBeenCalledTimes(2);
    });

    it('re-delivers an orchestration response as a new turn when the parent turn ends before reading it', async () => {
      const adapter = await spawnExecAdapter();
      const client = createSyntheticTurnClient([]);
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
      (adapter as unknown as { appServerClient: SyntheticTurnClient }).appServerClient = client;
      (adapter as unknown as { appServerThreadId: string }).appServerThreadId = 'thread-1';

      const firstTurn = adapter.sendInput('spawn a child');
      await vi.waitFor(() => expect(client.request).toHaveBeenCalledTimes(1));
      await adapter.sendOrchestrationResponse('Action: spawn_child\nchildId: child-42');

      client.notificationHandler?.({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
      });
      await firstTurn;
      await vi.waitFor(() => expect(client.request).toHaveBeenCalledTimes(4));
      expect(client.request.mock.calls[2]?.[0]).toBe('thread/inject_items');
      const redelivered = (client.request.mock.calls[2]?.[1]?.['items'] as { content: { text: string }[] }[] | undefined)?.[0]?.content[0]?.text;
      expect(redelivered).toContain('Harness re-delivery');
      expect(redelivered).toContain('child-42');
      expect(client.request.mock.calls[3]?.[0]).toBe('turn/start');
      expect(client.request.mock.calls[3]?.[1]?.['input']).toEqual([]);

      client.notificationHandler?.({
        method: 'turn/completed',
        params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } },
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(client.request).toHaveBeenCalledTimes(4);
    });

    it('emits status=idle in app-server mode for response stream disconnect failures', async () => {
      const adapter = await spawnExecAdapter();
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
      (adapter as unknown as { appServerClient: unknown }).appServerClient = {};
      vi.spyOn(
        adapter as unknown as { appServerSendMessage(m: string, a?: unknown): Promise<void> },
        'appServerSendMessage'
      ).mockRejectedValue(
        new Error(
          'stream disconnected before completion: Incomplete response returned, reason: content_filter - [codex_error_info: {"responseStreamDisconnected":{"httpStatusCode":null}}]'
        )
      );

      const statuses = collectStatuses(adapter);
      await expect(adapter.sendInput('retry me')).rejects.toThrow(/responseStreamDisconnected/i);

      expect(statuses).toEqual(['busy', 'idle']);
    });

    it('emits status=idle (not error) in app-server mode for a usage-limit rejection', async () => {
      // Regression for the 2026-07-11 park-fix incident: a Codex usage-limit
      // turn rejects sendInput() directly rather than emitting 'error', so it
      // never reached the on('error') park hook and instead dropped the
      // instance to 'error' status, wiping the message queue.
      const adapter = await spawnExecAdapter();
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
      (adapter as unknown as { appServerClient: unknown }).appServerClient = {};
      vi.spyOn(
        adapter as unknown as { appServerSendMessage(m: string, a?: unknown): Promise<void> },
        'appServerSendMessage'
      ).mockRejectedValue(
        new Error(
          "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 5:01 PM. - [codex_error_info: usageLimitExceeded]"
        )
      );

      const statuses = collectStatuses(adapter);
      await expect(adapter.sendInput('retry me')).rejects.toThrow(/usage limit/i);

      // The thread is alive — the account is throttled, not the session — so
      // this stays idle (and rethrows, letting instance-communication.ts's
      // tryParkOnProviderLimit park the session instead of erroring it).
      expect(statuses).toEqual(['busy', 'idle']);
    });

    it('emits status=error in app-server mode for fatal auth errors', async () => {
      const adapter = await spawnExecAdapter();
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
      (adapter as unknown as { appServerClient: unknown }).appServerClient = {};
      vi.spyOn(
        adapter as unknown as { appServerSendMessage(m: string, a?: unknown): Promise<void> },
        'appServerSendMessage'
      ).mockRejectedValue(new Error('unauthorized: authentication required'));

      const statuses = collectStatuses(adapter);
      await expect(adapter.sendInput('retry me')).rejects.toThrow(/unauthorized/i);

      // App-server mode keeps the stricter behavior because a failed turn
      // there may have broken the persistent thread/client; auth/session/model
      // errors require a fresh instance.
      expect(statuses).toEqual(['busy', 'error']);
    });

    it('emits status=error in app-server mode for session-not-found errors', async () => {
      const adapter = await spawnExecAdapter();
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;
      (adapter as unknown as { appServerClient: unknown }).appServerClient = {};
      vi.spyOn(
        adapter as unknown as { appServerSendMessage(m: string, a?: unknown): Promise<void> },
        'appServerSendMessage'
      ).mockRejectedValue(new Error('thread not found: thread-abc'));

      const statuses = collectStatuses(adapter);
      await expect(adapter.sendInput('retry me')).rejects.toThrow(/thread not found/i);

      expect(statuses).toEqual(['busy', 'error']);
    });

    it('emits an error output message with the underlying Codex error text', async () => {
      const adapter = await spawnExecAdapter();
      vi.spyOn(adapter, 'sendMessage').mockRejectedValue(
        new Error('Codex exec failed: http 500 Internal Server Error')
      );

      const outputs: OutputMessage[] = [];
      adapter.on('output', (msg: OutputMessage) => { outputs.push(msg); });

      await expect(adapter.sendInput('boom')).rejects.toThrow();
      const errorMessages = outputs.filter((o) => o.type === 'error');
      expect(errorMessages.length).toBeGreaterThanOrEqual(1);
      // A plain sentence is shown; the provider's own text is kept under Details.
      expect(errorMessages[0].content).not.toContain('http 500');
      expect(errorMessageText(errorMessages[0])).toContain('http 500');
      expect(errorMessages[0].metadata?.['errorPresentation']).toMatchObject({ action: 'retry' });
    });
  });
  describe('getLastContextUsage (WS4 truthful occupancy)', () => {
    type Internals = {
      useAppServer: boolean;
      lastTurnTokens: number;
      codexReportedContextWindow: number;
    };
    const appServerAdapter = (over: Partial<Internals> = {}): CodexCliAdapter => {
      const adapter = new CodexCliAdapter();
      const internals = adapter as unknown as Internals;
      internals.useAppServer = true;
      internals.lastTurnTokens = over.lastTurnTokens ?? 0;
      internals.codexReportedContextWindow = over.codexReportedContextWindow ?? 0;
      return adapter;
    };

    it('reports known occupancy from lastTurnTokens against the provider-reported window', () => {
      const adapter = appServerAdapter({ lastTurnTokens: 60_000, codexReportedContextWindow: 200_000 });
      expect(adapter.getLastContextUsage()).toEqual({
        status: 'known', used: 60_000, total: 200_000, source: 'provider-turn',
      });
    });

    it('tracks a later turn sample (no second accumulator)', () => {
      const adapter = appServerAdapter({ lastTurnTokens: 60_000, codexReportedContextWindow: 200_000 });
      (adapter as unknown as Internals).lastTurnTokens = 150_000;
      expect(adapter.getLastContextUsage()).toEqual({
        status: 'known', used: 150_000, total: 200_000, source: 'provider-turn',
      });
    });

    it('reports unknown: not-reported before the first occupancy sample', () => {
      const adapter = appServerAdapter({ codexReportedContextWindow: 200_000 });
      expect(adapter.getLastContextUsage()).toEqual({ status: 'unknown', reason: 'not-reported' });
    });

    it('falls back to the model-resolved window when Codex has not reported one', () => {
      // codexReportedContextWindow = 0 -> resolveContextWindow() uses the
      // model-capabilities registry, which is positive for the default model.
      const adapter = appServerAdapter({ lastTurnTokens: 50_000 });
      const observation = adapter.getLastContextUsage();
      expect(observation.status).toBe('known');
      if (observation.status === 'known') {
        expect(observation.used).toBe(50_000);
        expect(observation.total).toBeGreaterThan(0);
      }
    });

    it('reports unknown: invalid-sample for malformed values', () => {
      const negative = appServerAdapter({ lastTurnTokens: -5, codexReportedContextWindow: 200_000 });
      expect(negative.getLastContextUsage()).toEqual({ status: 'unknown', reason: 'invalid-sample' });

      const nan = appServerAdapter({ lastTurnTokens: Number.NaN, codexReportedContextWindow: 200_000 });
      expect(nan.getLastContextUsage()).toEqual({ status: 'unknown', reason: 'invalid-sample' });
    });
  });

  // ─── LT-004: app-server exit classification ────────────────
  //
  // Reproduces the live-test defect: killing a resident Codex app-server
  // process logged "Ignoring per-turn process exit for stateless exec
  // adapter" and skipped recovery entirely. Root cause: the adapter reset
  // `useAppServer` (and therefore `getAdapterCapabilities().residentSession`
  // / `getRuntimeCapabilities().supportsNativeCompaction`) to its
  // no-longer-resident value BEFORE emitting 'exit', so
  // instance-communication.ts's synchronous `isStatelessExecAdapter()`
  // check read the already-reset state and misclassified a genuine resident
  // crash as an exec-mode adapter's normal per-turn exit.
  describe('LT-004: app-server exit classification', () => {
    interface FakeAppServerClient {
      request: Mock<(method: string, params?: Record<string, unknown>) => Promise<{ threadId: string }>>;
      exitPromise: Promise<void>;
      getExitError(): Error | null;
      subscribeNotifications: Mock<(handler: (n: SyntheticNotification) => void) => () => void>;
    }

    async function buildResidentAppServerAdapter(): Promise<{
      adapter: CodexCliAdapter;
      crash(error: Error | null): Promise<void>;
    }> {
      const adapter = new CodexCliAdapter();
      let resolveExit!: () => void;
      let exitError: Error | null = null;
      const exitPromise = new Promise<void>((resolve) => {
        resolveExit = resolve;
      });
      const client: FakeAppServerClient = {
        request: vi.fn(async () => ({ threadId: 'thread-lt004' })),
        exitPromise,
        getExitError: () => exitError,
        subscribeNotifications: vi.fn(() => () => {}),
      };
      vi.spyOn(
        adapter as unknown as { connectAppServer(cwd: string): Promise<unknown> },
        'connectAppServer',
      ).mockResolvedValue(client);

      await (adapter as unknown as { initAppServerMode(): Promise<void> }).initAppServerMode();
      // spawn() normally flips isSpawned/useAppServer=true once app-server
      // init resolves; calling initAppServerMode() directly here (to avoid
      // driving the full spawn()/checkStatus() path) skips that, so the test
      // sets both directly to reach the same post-init state spawn() would
      // have reached before the process later crashes.
      (adapter as unknown as { isSpawned: boolean }).isSpawned = true;
      (adapter as unknown as { useAppServer: boolean }).useAppServer = true;

      return {
        adapter,
        async crash(error) {
          exitError = error;
          resolveExit();
          // Flush the microtask chain: client.exitPromise.then(...) inside
          // CodexAppServerThreadRuntime.attach() must run before the
          // onExit callback (and therefore the adapter's 'exit' emit) fires.
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        },
      };
    }

    it('still reports an active resident session to synchronous exit listeners when the app-server connection has just failed', async () => {
      const { adapter, crash } = await buildResidentAppServerAdapter();
      expect(adapter.isAppServerMode()).toBe(true);

      let residentAtExit: boolean | undefined;
      let nativeCompactionAtExit: boolean | undefined;
      adapter.on('exit', () => {
        residentAtExit = adapter.getAdapterCapabilities().residentSession;
        nativeCompactionAtExit = adapter.getRuntimeCapabilities().supportsNativeCompaction;
      });

      await crash(new Error('codex app-server crashed'));

      expect(residentAtExit).toBe(true);
      expect(nativeCompactionAtExit).toBe(true);
      // After the exit listeners have run, the adapter correctly reports it
      // is no longer resident/app-server for anything that queries it later.
      expect(adapter.getAdapterCapabilities().residentSession).toBe(false);
      expect(adapter.isAppServerMode()).toBe(false);
    });

    it('is never classified as a stateless exec adapter by isStatelessExecAdapter while its exit listeners run', async () => {
      const { adapter, crash } = await buildResidentAppServerAdapter();

      let classifiedAsStatelessAtExit: boolean | undefined;
      adapter.on('exit', () => {
        classifiedAsStatelessAtExit = isStatelessExecAdapter(adapter as unknown as CliAdapter);
      });

      await crash(new Error('codex app-server crashed'));

      expect(classifiedAsStatelessAtExit).toBe(false);
    });

    it('regression: an adapter that never entered app-server mode is still classified as a stateless exec adapter', () => {
      const adapter = new CodexCliAdapter();
      expect((adapter as unknown as { useAppServer: boolean }).useAppServer).toBe(false);
      expect(isStatelessExecAdapter(adapter as unknown as CliAdapter)).toBe(true);
    });
  });
});
