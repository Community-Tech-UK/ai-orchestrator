import { subscribeCostAttribution } from '../core/system/cost-attribution';
import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import type { CliAdapter } from '../cli/adapters/adapter-factory';
import type { Instance, OutputMessage } from '../../shared/types/instance.types';
import { getSelfWakeupTracker, SelfWakeupTracker } from './self-wakeup-tracker';
import { bindRawAdapterProviderEvents } from './instance-communication-provider-events';
import { drainClaudeSubagentUsage, observeClaudeSubagentUsage } from '../cli/adapters/claude-subagent-usage';
import {
  buildParsedToolResultEvidenceIngress,
  buildRawToolResultEvidenceIngress,
} from './instance-provider-event-ingress';
import type { CliAsyncWorkEvent } from '../cli/adapters/claude-cli-async-work';

describe('raw adapter provider-event evidence ingress', () => {
  it('records what a helper spent even when it stopped with a runtime the session has already left',()=>{
    const adapter=new EventEmitter() as CliAdapter;
    const records:unknown[]=[];
    const unsubscribe=subscribeCostAttribution(record=>records.push(record));
    bindRawAdapterProviderEvents({adapter,isStale:()=>true,emit:vi.fn(),getInstance:()=>evidenceInstance()});
    const sample={toolUseId:'agent-tool',finalContextTokens:100,toolUses:2,durationMs:3,final:false};
    adapter.emit('subagent_usage',sample);
    adapter.emit('subagent_usage',{...sample,final:true,transcriptCost:0.5});
    unsubscribe();
    expect(records).toEqual([expect.objectContaining({subagentUsage:true,toolUseId:'agent-tool',helperTranscriptCost:0.5})]);
  });

  // Hibernation, fork and respawn remove the listeners first, then stop the process.
  it('records an unfinished helper although teardown removed the listeners before stopping the process',()=>{
    const adapter=new EventEmitter() as CliAdapter;
    const records:unknown[]=[];
    const unsubscribe=subscribeCostAttribution(record=>records.push(record));
    bindRawAdapterProviderEvents({adapter,isStale:()=>false,emit:vi.fn(),getInstance:()=>evidenceInstance()});
    observeClaudeSubagentUsage(adapter,{type:'system',subtype:'task_started',task_type:'local_agent',task_id:'a1',
      tool_use_id:'agent-tool',is_backgrounded:true});
    observeClaudeSubagentUsage(adapter,{type:'system',subtype:'task_progress',task_id:'a1',tool_use_id:'agent-tool',
      usage:{total_tokens:100,tool_uses:2,duration_ms:3}});
    adapter.removeAllListeners();
    drainClaudeSubagentUsage(adapter);
    unsubscribe();
    expect(records).toEqual([expect.objectContaining({subagentUsage:true,toolUseId:'agent-tool',toolUses:2})]);
  });

  it('records one finished subagent with parent identity and numeric telemetry only',()=>{
    const adapter=new EventEmitter() as CliAdapter;
    const records:unknown[]=[];
    const unsubscribe=subscribeCostAttribution(record=>records.push(record));
    bindRawAdapterProviderEvents({adapter,isStale:()=>false,emit:vi.fn(),getInstance:()=>evidenceInstance()});
    const sample={toolUseId:'agent-tool',finalContextTokens:100,toolUses:2,durationMs:300,final:false,description:'model-written text'};
    adapter.emit('subagent_usage',sample);adapter.emit('subagent_usage',{...sample,final:true});
    adapter.emit('subagent_usage',{...sample,final:true});unsubscribe();
    expect(records).toHaveLength(1);expect(records[0]).toMatchObject({purpose:'subagent',costSource:'unknown',
      subagentUsage:true,instanceId:'instance-1',sessionId:'session-1',finalContextTokens:100,toolUses:2,durationMs:300});
    expect(records[0]).not.toHaveProperty('description');
  });
  it('offers the exact raw tool result to evidence capture before publishing the forensic event', () => {
    const adapter = new EventEmitter() as CliAdapter;
    const order: string[] = [];
    const captureToolResult = vi.fn((toolCall) => {
      order.push(`capture:${toolCall.result}`);
    });
    const emit = vi.fn(() => order.push('emit'));
    bindRawAdapterProviderEvents({
      adapter,
      isStale: () => false,
      captureToolResult,
      emit,
    });

    adapter.emit('tool_result', {
      id: 'tool-1',
      name: 'Read',
      arguments: { path: 'README.md' },
      result: 'first\r\nsecond\n',
    });

    expect(order).toEqual(['capture:first\r\nsecond\n', 'emit']);
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'tool_result', output: 'first\r\nsecond\n' }),
      expect.objectContaining({ raw: expect.objectContaining({ source: 'adapter-event:tool_result' }) }),
    );
  });

  it('forwards current async-work events without adding them to provider runtime evidence', () => {
    const adapter = new EventEmitter() as CliAdapter;
    const observeAsyncWork = vi.fn();
    const emit = vi.fn();
    bindRawAdapterProviderEvents({
      adapter,
      isStale: () => false,
      observeAsyncWork,
      emit,
    });
    const event: CliAsyncWorkEvent = {
      phase: 'started',
      workId: 'bg-1',
      kind: 'background-shell',
    };

    adapter.emit('async_work', event);

    expect(observeAsyncWork).toHaveBeenCalledWith(event);
    expect(emit).not.toHaveBeenCalled();
  });

  it('drops async-work events from a replaced adapter generation', () => {
    const adapter = new EventEmitter() as CliAdapter;
    const observeAsyncWork = vi.fn();
    bindRawAdapterProviderEvents({
      adapter,
      isStale: () => true,
      observeAsyncWork,
      emit: vi.fn(),
    });

    adapter.emit('async_work', {
      phase: 'started',
      workId: 'bg-1',
      kind: 'background-shell',
    } satisfies CliAsyncWorkEvent);

    expect(observeAsyncWork).not.toHaveBeenCalled();
  });

  it('builds one stable logical key for parsed and raw views of the same result', () => {
    const instance = evidenceInstance();
    const parsed: OutputMessage = {
      id: 'message-1',
      timestamp: 1,
      type: 'tool_result',
      content: 'exact\r\nbytes\n',
      metadata: { tool_use_id: 'tool-1', name: 'Read', turnId: 'turn-1' },
    };

    const parsedIngress = buildParsedToolResultEvidenceIngress(instance, parsed);
    const rawIngress = buildRawToolResultEvidenceIngress(instance, {
      id: 'tool-1',
      name: 'Read',
      arguments: { path: 'README.md' },
      result: 'exact\r\nbytes\n',
    });

    expect(parsedIngress).toMatchObject({
      queueId: 'instance-1',
      conversationId: 'conversation-1',
      captureKey: 'tool-result:turn-1:tool-1',
      turnRef: 'turn-1',
      toolCallRef: 'tool-1',
      toolName: 'Read',
      sourceKind: 'file',
      mimeType: 'text/plain;charset=utf-8',
    });
    expect(rawIngress).toMatchObject({
      captureKey: parsedIngress?.captureKey,
      turnRef: 'turn-1',
      toolCallRef: 'tool-1',
    });
    expect(new TextDecoder().decode(parsedIngress?.content)).toBe('exact\r\nbytes\n');
    expect(new TextDecoder().decode(rawIngress?.content)).toBe('exact\r\nbytes\n');
  });

  it('does not claim capture when evidence mode or app-owned conversation identity is absent', () => {
    const instance = evidenceInstance();
    instance.contextEvidence = { mode: 'off', captureFailureCount: 0 };

    expect(buildRawToolResultEvidenceIngress(instance, {
      id: 'tool-1', name: 'Read', arguments: {}, result: 'hidden',
    })).toBeNull();

    instance.contextEvidence = { mode: 'shadow', captureFailureCount: 0 };
    expect(buildRawToolResultEvidenceIngress(instance, {
      id: 'tool-1', name: 'Read', arguments: {}, result: 'hidden',
    })).toBeNull();
  });
});

function evidenceInstance(): Instance {
  return {
    id: 'instance-1', displayName: 'Evidence', createdAt: 1, historyThreadId: 'history-1',
    parentId: null, childrenIds: [], supervisorNodeId: '', depth: 0,
    terminationPolicy: 'terminate-children', launchMode: 'orchestrated', executionLocation: { type: 'local' },
    contextInheritance: {} as Instance['contextInheritance'],
    agentId: 'build', agentMode: 'build', planMode: { enabled: false, state: 'off' },
    status: 'processing', contextUsage: { used: 0, total: 1_000, percentage: 0 },
    lastActivity: 1, processId: 1, sessionId: 'session-1', providerSessionId: 'provider-session-1',
    activeTurnId: 'turn-1', workingDirectory: '/tmp', yoloMode: false, provider: 'claude',
    outputBuffer: [], outputBufferMaxSize: 10, communicationTokens: new Map(), subscribedTo: [],
    totalTokensUsed: 0, requestCount: 0, errorCount: 0, restartCount: 0, restartEpoch: 0,
    contextEvidence: { mode: 'shadow', conversationId: 'conversation-1', captureFailureCount: 0 },
  };
}


describe('self wakeup provider-event wiring', () => {
  it('forwards current events and ignores a stale adapter', () => {
    const adapter = new EventEmitter() as CliAdapter;
    SelfWakeupTracker._resetForTesting();
    const tracker = getSelfWakeupTracker();
    let stale = false;
    const observeSelfWakeup = vi.fn(event => tracker.observe('stub-session', event));
    bindRawAdapterProviderEvents({ adapter, isStale: () => stale, emit: vi.fn(), observeSelfWakeup });
    const now = Date.now();
    const event = { kind: 'requested', toolUseId: 'stub', requestedAt: now, delaySeconds: 90, dueAt: now + 90_000, reason: '' };
    try {
      adapter.emit('self_wakeup', event);
      stale = true;
      adapter.emit('self_wakeup', { kind: 'stopped', toolUseId: 'stop', requestedAt: now });
      expect(observeSelfWakeup).toHaveBeenCalledExactlyOnceWith(event);
      expect(tracker.hasPending('stub-session')).toBe(true);
    } finally { SelfWakeupTracker._resetForTesting(); }
  });
});

describe('turn start provider-event wiring', () => {
  it('passes on who started the turn, treats an unlabelled start as the provider\'s, and ignores a stale adapter', () => {
    const adapter = new EventEmitter() as CliAdapter;
    let stale = false;
    const observeTurnStarted = vi.fn();
    bindRawAdapterProviderEvents({ adapter, isStale: () => stale, emit: vi.fn(), observeTurnStarted });
    adapter.emit('turn_started', { source: 'harness-send' });
    adapter.emit('turn_started', { source: 'provider' });
    adapter.emit('turn_started');
    stale = true;
    adapter.emit('turn_started', { source: 'harness-send' });
    expect(observeTurnStarted.mock.calls).toEqual([['harness-send'], ['provider'], ['provider']]);
  });
});
