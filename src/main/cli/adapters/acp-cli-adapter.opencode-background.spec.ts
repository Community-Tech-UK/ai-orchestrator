import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitializedAgentHarness, TestAcpCliAdapter } from './acp-cli-adapter.test-helpers';

// LT-1221: the order below is the one captured from OpenCode 2.4.5 (two background sub-agents).
const SESSION = 'sess-acp-1';
const child = (id: string) => ({ 'opencode/child-session': { id, parentID: SESSION, depth: 1, title: 'Task' } });
const launch = (toolCallId: string, childId: string) => ({
  sessionUpdate: 'tool_call_update', toolCallId, status: 'completed',
  content: [{ type: 'content', content: { type: 'text', text: 'The subagent is working in the background.' } }],
  rawOutput: { metadata: { sessionID: childId, status: 'running', truncated: false } },
});
const text = (messageId: string, value: string) => ({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: value } });

function setup() {
  const proc = createInitializedAgentHarness();
  const adapter = new TestAcpCliAdapter(proc, { workingDirectory: '/tmp' });
  adapter.configureOpenCodeV2(true);
  const statuses: string[] = [];
  adapter.on('status', (status: string) => statuses.push(status));
  adapter.on('error', () => undefined);
  const update = (value: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    proc.notify('session/update', { sessionId: SESSION, update: { ...value, ...extra } });
  return { proc, adapter, statuses, update };
}

describe('OpenCode 2 background sub-agents keep the session busy (LT-1221)', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('stays busy from the launch message to the last late answer, then goes idle once', async () => {
    const { proc, adapter, statuses, update } = setup();
    try {
      await adapter.spawn();
      proc.onRequest('session/prompt', (request) => {
        update(text('m1', 'Launching both.'));
        update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'subagent', kind: 'think', status: 'pending' });
        update({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'subagent', kind: 'think', status: 'pending' });
        update(launch('t1', 'c1'));
        update(launch('t2', 'c2'));
        update({ sessionUpdate: 'tool_call', toolCallId: 'c1:shell', status: 'in_progress', kind: 'execute', title: 'shell' }, { _meta: child('c1') });
        update({ sessionUpdate: 'tool_call', toolCallId: 'c2:shell', status: 'in_progress', kind: 'execute', title: 'shell' }, { _meta: child('c2') });
        update(text('m2', 'Both are running.'));
        setImmediate(() => proc.respond(request.id, { stopReason: 'end_turn' }));
      });
      const response = await adapter.sendMessage({ role: 'user', content: 'launch two' });
      expect(response.metadata?.['stopReason']).toBe('end_turn');
      expect(statuses.at(-1)).toBe('busy'); // end_turn did not make it idle

      await vi.advanceTimersByTimeAsync(6_000);
      update(text('m3', 'Alpha finished.'));
      await vi.advanceTimersByTimeAsync(35_000);
      expect(statuses.at(-1)).toBe('busy'); // the second child is silent but still working
      update(text('m4', 'Both done: alpha and beta.'));
      await vi.advanceTimersByTimeAsync(4_000);
      expect(statuses.at(-1)).toBe('busy');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(statuses.at(-1)).toBe('idle');
      expect(statuses.filter((status) => status === 'idle')).toHaveLength(1);
    } finally { proc.exit(); await adapter.terminate(false); }
  });

  it('goes idle at the end of a turn with no background work, as before', async () => {
    const { proc, adapter, statuses, update } = setup();
    try {
      await adapter.spawn();
      proc.onRequest('session/prompt', (request) => {
        update(text('m1', 'pong'));
        setImmediate(() => proc.respond(request.id, { stopReason: 'end_turn' }));
      });
      await adapter.sendMessage({ role: 'user', content: 'ping' });
      expect(statuses.at(-1)).toBe('idle');
    } finally { proc.exit(); await adapter.terminate(false); }
  });

  it('does not wait for a sub-agent that finished inside the turn', async () => {
    const { proc, adapter, statuses, update } = setup();
    try {
      await adapter.spawn();
      proc.onRequest('session/prompt', (request) => {
        update(launch('t1', 'c1'));
        update({ sessionUpdate: 'tool_call', toolCallId: 'c1:shell', status: 'in_progress', kind: 'execute', title: 'shell' }, { _meta: child('c1') });
        update({ sessionUpdate: 'tool_call_update', toolCallId: 'c1:shell', status: 'completed' }, { _meta: child('c1') });
        update(text('m1', 'The sub-agent reported quick.'));
        setImmediate(() => proc.respond(request.id, { stopReason: 'end_turn' }));
      });
      await adapter.sendMessage({ role: 'user', content: 'one quick child' });
      expect(statuses.at(-1)).toBe('idle');
    } finally { proc.exit(); await adapter.terminate(false); }
  });

  it('Stop ends the hold, asks OpenCode to cancel and reports idle after the request completed', async () => {
    const { proc, adapter, statuses, update } = setup();
    try {
      await adapter.spawn();
      proc.onRequest('session/prompt', (request) => {
        update(launch('t1', 'c1'));
        setImmediate(() => proc.respond(request.id, { stopReason: 'end_turn' }));
      });
      await adapter.sendMessage({ role: 'user', content: 'launch one' });
      expect(statuses.at(-1)).toBe('busy');
      const result = adapter.interrupt();
      expect(result.status).toBe('accepted');
      expect(statuses.at(-1)).toBe('busy'); // idle follows the completion, not the call
      await (result as { completion?: Promise<unknown> }).completion;
      expect(statuses.at(-1)).toBe('idle');
      expect(proc.receivedMessages.some((message) => 'method' in message && message.method === 'session/cancel')).toBe(true);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(statuses.filter((status) => status === 'idle')).toHaveLength(1);
    } finally { proc.exit(); await adapter.terminate(false); }
  });
});
