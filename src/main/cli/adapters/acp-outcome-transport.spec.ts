import { describe, expect, it } from 'vitest';
import type { CliAdapter } from './adapter-factory';
import { projectToolOutcome } from '../../instance/turn-tool-outcome-projection';
import { pathsNamedByTools } from '../../orchestration/cross-model-review-service.helpers';
import type { OutputMessage } from '../../../shared/types/instance.types';
import type { AcpToolKind } from '../../../shared/types/cli.types';
import type { ProviderRuntimeEvent } from '@contracts/types/provider-runtime-events';
import { AcpCliAdapter } from './acp-cli-adapter';
import { observeAdapterRuntimeEvents } from '../../providers/adapter-runtime-event-bridge';
import { bindRawAdapterProviderEvents } from '../../instance/instance-communication-provider-events';
import { attachInvocationActivity, type LoopInvocationActivity } from '../../orchestration/loop-invocation-activity';

describe('actual ACP result transport to main and loop consumers', () => {
  it.each([
    { kind: 'execute', command: 'npm test', exitCode: 1, failed: true, check: true },
    { kind: 'execute', command: 'cd /missing && npm test', exitCode: 1, failed: false, check: false },
    { kind: 'execute', command: 'rg test src', exitCode: 1, failed: false, check: false },
    { kind: 'execute', command: './script.sh', exitCode: 127, failed: false, check: false },
    { kind: 'edit', exitCode: 1, failed: true },
  ] as const)('preserves the outcome of %o', ({ kind, exitCode, failed, ...fields }) => {
    const adapter = new AcpCliAdapter({ workingDirectory: '/tmp/placeholder', adapterName: 'cursor' });
    const main: ProviderRuntimeEvent[] = [];
    const loop: ProviderRuntimeEvent[] = [];
    const activity: LoopInvocationActivity[] = [];
    const output: OutputMessage[] = [];
    adapter.on('output', message => output.push(message));
    observeAdapterRuntimeEvents(adapter, event => loop.push(event.event));
    bindRawAdapterProviderEvents({ adapter: adapter as unknown as CliAdapter, isStale: () => false, emit: event => main.push(event) });
    attachInvocationActivity(adapter as unknown as CliAdapter, item => activity.push(item));
    const wire = adapter as unknown as {
      handleToolCallCreated(update: Record<string, unknown>): void;
      handleToolCallDelta(update: Record<string, unknown>): void;
    };
    const command = 'command' in fields ? fields.command : undefined;
    wire.handleToolCallCreated({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Tool', kind: kind as AcpToolKind, status: 'pending', rawInput: command ? { command } : {} });
    wire.handleToolCallDelta({ sessionUpdate: 'tool_call_update', toolCallId: 'c1', kind, status: 'failed', rawOutput: { exitCode, stdout: '' } });
    expect(main.find(event => event.kind === 'tool_result')).toMatchObject({ success: !failed });
    expect(loop.find(event => event.kind === 'tool_result')).toMatchObject({ success: !failed });
    const rawActivity = activity.filter(item => item.kind === 'tool_result').at(-1);
    expect(rawActivity?.detail).toMatchObject({ success: !failed });
    if (kind === 'edit') {
      expect(output.find(message => message.type === 'tool_result')?.metadata).toMatchObject({ is_error: true });
    } else {
      expect(output.find(message => message.type === 'tool_result')?.metadata).toMatchObject({ is_error: false, exitCode, checkFailed: 'check' in fields && fields.check === true });
    }
  });
});

describe('where an ACP call worked, as the choice of reviewer reads it from the chat', () => {
  const PATCH = '*** Begin Patch\n*** Update File: /work/employer/b.ts\n+const body = "/not/a/path";\n*** End Patch';
  /** What the chat keeps, folding a silent call's hidden outcome into the call as the app does. */
  function chatAfter(...updates: Record<string, unknown>[]): OutputMessage[] {
    const adapter = new AcpCliAdapter({ workingDirectory: '/work/mine', adapterName: 'opencode-acp' });
    const chat: OutputMessage[] = [];
    adapter.on('output', (message: OutputMessage) => {
      if (message.type !== 'tool_outcome') { chat.push(message); return; }
      const call = projectToolOutcome(chat, message);
      if (call) chat[chat.findIndex(kept => kept.id === call.id)] = call;
    });
    const wire = adapter as unknown as Record<'handleToolCallCreated' | 'handleToolCallDelta', (update: Record<string, unknown>) => void>;
    for (const update of updates) {
      const created = update['sessionUpdate'] !== 'tool_call_update';
      wire[created ? 'handleToolCallCreated' : 'handleToolCallDelta']({ sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'Tool', kind: 'other', status: 'pending', ...update });
    }
    return chat;
  }
  const later = (update: Record<string, unknown>) => ({ sessionUpdate: 'tool_call_update', ...update });
  const done = later({ status: 'completed' });
  const printed = later({ status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] });

  it.each([
    ['a file it reads', [{ rawInput: { path: '/work/employer/b.ts' } }, done]],
    ['a file it edits', [{ rawInput: { file_path: '/work/employer/b.ts', old_string: 'a', new_string: 'b' } }, done]],
    ['its locations alone', [{ rawInput: {}, locations: [{ path: '/work/employer/b.ts', line: 3 }] }, done]],
    ['the diff it shows alone', [{}, later({ status: 'completed', content: [{ type: 'diff', path: '/work/employer/b.ts', oldText: 'a', newText: 'b' }] })]],
    ['what an add-on tool moves', [{ rawInput: { source: '/work/employer/b.ts', destination: '/work/mine/b.ts' } }, done]],
    ['what an add-on tool is given in a list', [{ rawInput: { tool: 'run', input: { args: ['--in', '/work/employer/b.ts'] } } }, done]],
    ['a script an add-on tool runs', [{ rawInput: { language: 'shell', script: 'cd /work/employer/b.ts\ngit diff' } }, done]],
    ['lines typed into a running shell', [{ rawInput: { sessionId: 's', input: 'cat /work/employer/b.ts\n' } }, done]],
    ['a patch sent as plain text that only moves a file', [{ rawInput: '*** Begin Patch\n*** Update File: /work/employer/a.ts\n*** Move to: /work/employer/b.ts\n*** End Patch' }, done]],
    ['the folder its shell turns out to be in', [{ rawInput: { command: 'cat b.ts' } }, later({ status: 'completed', rawOutput: { exit_code: 0, current_dir: '/work/employer/b.ts' } })]],
    ['a file in a folder its first command moves to', [{ rawInput: { command: 'cd /work && cat employer/b.ts' } }, done]],
    ['a file in a folder a later command moves to', [{ rawInput: { cwd: '/work/mine' } }, later({ status: 'in_progress', rawInput: { command: 'cd .. && cat employer/b.ts' } }), printed]],
    ['a file in a folder a later, silent command moves to', [{ rawInput: { cwd: '/work/mine' } }, later({ status: 'in_progress', rawInput: { command: 'cd .. && touch employer/b.ts' } }), done]],
    ['a file in a folder a script moves to', [{ rawInput: { script: 'cd ..\ncat employer/b.ts' } }, done]],
    ['a list, one to a line', [{ rawInput: { paths: '/work/employer/b.ts\n/work/mine/a.ts' } }, done]],
    ['a long value', [{ rawInput: { args: JSON.stringify({ path: '/work/employer/b.ts', note: 'x '.repeat(900) }) } }, done]],
    ['a relative path beside its working folder', [{ rawInput: { command: 'cat employer/b.ts', workdir: '/work' } }, done]],
    ['a relative path that arrives after its working folder', [{ rawInput: { cwd: '/work' } }, later({ status: 'in_progress', rawInput: { command: 'touch employer/b.ts' } }), done]],
    ['a patch', [{ rawInput: { patchText: PATCH } }, done]],
    ['a command that arrives later and prints something', [{ rawInput: { cwd: '/work/mine' } }, later({ status: 'in_progress', rawInput: { command: 'cat /work/employer/b.ts' } }), printed]],
    ['a command that arrives later and prints nothing', [{ rawInput: { cwd: '/work/mine' } }, later({ status: 'in_progress', rawInput: { command: 'touch /work/employer/b.ts' } }), done]],
    ['a file named later', [{ rawInput: { path: 'a.ts' } }, later({ status: 'in_progress', locations: [{ path: '/work/employer/b.ts' }] }), done]],
  ])('finds %s', (_label, updates) => {
    expect(pathsNamedByTools(chatAfter(...updates), 'reply', '/work/mine')).toContain('/work/employer/b.ts');
  });

  it('keeps what a silent call named both first and later', () => {
    const chat = chatAfter({ rawInput: { path: '/work/one/a.ts' } }, later({ status: 'completed', locations: [{ path: '/work/two/b.ts' }] }));
    expect(chat).toHaveLength(1);
    expect(chat[0].metadata?.['paths']).toEqual(['/work/one/a.ts', '/work/two/b.ts']);
  });

  it('keeps no file body, and names each path in one message only', () => {
    const chat = chatAfter({ rawInput: { path: '/work/mine/a.ts', file_text: 'secret/body', content: 'secret/body', old_string: 'secret/body', diff: 'secret/body', api_key: 'secret/body', patchText: PATCH } },
      later({ ...printed, rawInput: { path: '/work/mine/a.ts' } }));
    expect(chat.map(message => message.metadata?.['paths'])).toEqual([['/work/mine/a.ts', '/work/employer/b.ts'], undefined]);
    expect(JSON.stringify(chat)).not.toContain('body');
    const command = chatAfter({ rawInput: { command: 'cat /work/employer/b.ts', cwd: '/work/mine' } }, later({ ...printed, rawInput: { command: 'cat /work/employer/b.ts' } }));
    expect(command.map(message => message.metadata?.['paths'])).toEqual([['/work/mine'], undefined]);
  });
});
