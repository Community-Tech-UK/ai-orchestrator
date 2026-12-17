import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliStreamMessage } from '../../../shared/types/cli.types';
import type { Instance } from '../../../shared/types/instance.types';
import type { RawCliPayload } from './claude-cli-adapter.types';
import { processClaudeAssistantMessage, type ClaudeAssistantMessageHost } from './claude-assistant-message';
import { applyClaudeResultUsage } from './claude-result-usage';
import { recordInstanceContextCall } from '../../context/instance-cache-usage';
import { CacheAnalyticsService } from '../../context/cache-analytics-service';

vi.mock('../../core/system/provider-quota-service', () => ({
  getProviderQuotaService: () => ({ getSnapshot: () => ({ plan: 'pro', windows: [] }) }),
}));
vi.mock('../../core/system/copilot-credit-recorder', () => ({
  getCopilotCreditRecorder: () => ({ getCopilotCacheState: () => [] }),
}));

const instance = { id: 'i1', provider: 'claude', currentModel: 'sonnet', accountProfileId: 'acct' } as Instance;

interface FrameUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

function frame(messageId: string | undefined, usage: FrameUsage): [CliStreamMessage, RawCliPayload] {
  const raw: RawCliPayload = {
    type: 'assistant',
    message: {
      ...(messageId !== undefined ? { id: messageId } : {}),
      content: [{ type: 'text', text: 'hello' }],
      usage,
    },
  };
  return [{ type: 'assistant', timestamp: 1_700_000_000_000 } as CliStreamMessage, raw];
}

function createHost(): { host: ClaudeAssistantMessageHost; contexts: Record<string, unknown>[] } {
  const contexts: Record<string, unknown>[] = [];
  const host: ClaudeAssistantMessageHost = {
    emit(event: string, ...args: unknown[]): boolean {
      if (event === 'context') {
        contexts.push(args[0] as Record<string, unknown>);
        recordInstanceContextCall(instance, args[0]);
      }
      return true;
    },
    rememberToolUse: () => undefined,
    emitAsyncWork: () => undefined,
    emitAskUserQuestionInputRequired: () => undefined,
    lastKnownContextWindow: 200_000,
    hasPerCallUsageThisTurn: false,
    lastObservedContextUsage: null,
  };
  return { host, contexts };
}

describe('claude per-call cache accounting across multi-frame calls', () => {
  beforeEach(() => {
    CacheAnalyticsService._resetForTesting();
  });

  it('charges a cache rewrite once per provider call, not once per assistant frame', () => {
    const { host, contexts } = createHost();
    const service = CacheAnalyticsService.getInstance();
    const cold = { input_tokens: 0, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 120_000 };
    const warmMiss = { input_tokens: 100_000, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };

    processClaudeAssistantMessage(host, ...frame('msg_call_1', cold));

    // One provider call flushed as thinking, text and tool_use frames: same
    // message.id and same call usage on every frame.
    for (let i = 0; i < 3; i++) {
      processClaudeAssistantMessage(host, ...frame('msg_call_2', warmMiss));
    }

    expect(contexts).toHaveLength(4);
    for (const context of contexts) {
      expect(context).toMatchObject({ total: 200_000, mainThread: true });
    }
    expect(contexts.map(context => context['callId'])).toEqual(['msg_call_1', 'msg_call_2', 'msg_call_2', 'msg_call_2']);

    const report = service.getReport('i1');
    // The cold-cache call costs one 100K-token rewrite — not one per frame.
    expect(report.rewriteTokens).toBe(100_000);
    expect(report.samples).toHaveLength(2);
    expect(report.lastBreak).toMatchObject({ missedTokens: 100_000 });
  });

  it('still charges a later call with its own identity', () => {
    const { host } = createHost();
    const service = CacheAnalyticsService.getInstance();
    const cold = { input_tokens: 0, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 120_000 };
    const miss = { input_tokens: 80_000, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 20_000 };

    processClaudeAssistantMessage(host, ...frame('msg_a', cold));
    processClaudeAssistantMessage(host, ...frame('msg_b', miss));
    processClaudeAssistantMessage(host, ...frame('msg_c', miss));

    const report = service.getReport('i1');
    expect(report.rewriteTokens).toBe(160_000);
  });

  it('keeps per-frame accounting when frames carry no provider call identity', () => {
    const { host, contexts } = createHost();
    const service = CacheAnalyticsService.getInstance();
    const cold = { input_tokens: 0, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 120_000 };
    const warmMiss = { input_tokens: 100_000, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };

    processClaudeAssistantMessage(host, ...frame(undefined, cold));
    processClaudeAssistantMessage(host, ...frame(undefined, warmMiss));
    processClaudeAssistantMessage(host, ...frame(undefined, warmMiss));

    expect(contexts).toHaveLength(3);
    for (const context of contexts) expect(context['callId']).toBeUndefined();
    // No identity to group on: every frame is accounted exactly as before.
    expect(service.getReport('i1').rewriteTokens).toBe(200_000);
  });

  it('keeps occupancy updates on every frame of one call', () => {
    const { host, contexts } = createHost();
    const usage = { input_tokens: 10_000, output_tokens: 5, cache_creation_input_tokens: 2_000, cache_read_input_tokens: 8_000 };
    for (let i = 0; i < 3; i++) {
      processClaudeAssistantMessage(host, ...frame('msg_occ', usage));
    }
    expect(contexts.map(context => context['used'])).toEqual([20_005, 20_005, 20_005]);
    expect(host.lastObservedContextUsage).toEqual({ used: 20_005, total: 200_000 });
    expect(host.hasPerCallUsageThisTurn).toBe(true);
  });
});

function host() {
  return { emit: vi.fn().mockReturnValue(true), rememberToolUse: vi.fn(), emitAsyncWork: vi.fn(), emitAskUserQuestionInputRequired: vi.fn(), lastKnownContextWindow: 200_000, hasPerCallUsageThisTurn: false, lastObservedContextUsage: { used: 1000, total: 200_000 } } satisfies ClaudeAssistantMessageHost;
}
const helperMessage = { type: 'assistant', timestamp: 1 } as CliStreamMessage;
describe('main conversation context usage', () => {
  it('does not let helper usage overwrite the ring or the session status, but keeps output', () => {
    const h = host();
    processClaudeAssistantMessage(h, helperMessage, { type: 'assistant', parent_tool_use_id: 'helper', message: { content: [{ type: 'text', text: 'helper output' }], usage: { input_tokens: 180_000 } } });
    expect(h.emit.mock.calls.filter(([event]) => event === 'context')).toEqual([]);
    expect(h.lastObservedContextUsage.used).toBe(1000); expect(h.hasPerCallUsageThisTurn).toBe(false);
    expect(h.emit).not.toHaveBeenCalledWith('status', 'busy'); expect(h.emit).toHaveBeenCalledWith('output', expect.objectContaining({ content: 'helper output' }));
  });
  it('keeps main-thread usage authoritative and result cost cannot overwrite it', () => {
    const h = host();
    processClaudeAssistantMessage(h, helperMessage, { type: 'assistant', parent_tool_use_id: '', message: { usage: { input_tokens: 2000 } } });
    processClaudeAssistantMessage(h, helperMessage, { type: 'assistant', parent_tool_use_id: 'helper', message: { usage: { input_tokens: 180_000 } } });
    applyClaudeResultUsage({ ...h, contextWindowFloor: 200_000 }, { type: 'result', total_cost_usd: 0.1, usage: { input_tokens: 190_000 } });
    expect(h.lastObservedContextUsage.used).toBe(2000);
    expect(h.emit.mock.calls.filter(([event]) => event === 'context')).toHaveLength(1);
    expect(h.emit).toHaveBeenCalledWith('cost', { costEstimate: 0.1 });
  });
  it('allows the result fallback when only helper frames supplied usage', () => {
    const h = host();
    processClaudeAssistantMessage(h, helperMessage, { type: 'assistant', parent_tool_use_id: 'helper', message: { usage: { input_tokens: 180_000 } } });
    applyClaudeResultUsage({ ...h, contextWindowFloor: 200_000 }, { type: 'result', usage: { input_tokens: 3000 } });
    expect(h.emit).toHaveBeenCalledWith('context', expect.objectContaining({ used: 3000 }));
  });
});

describe("Claude Code's own report of a failed API call", () => {
  // Abridged from Claude Code's live stream on 17 December 2026, a run whose API port refused connections. The saved
  // transcript of the same reply spells the flag `isApiErrorMessage`.
  const reported = (overrides: Partial<RawCliPayload> = {}, model = '<synthetic>'): RawCliPayload => ({
    type: 'assistant', error: 'server_error', is_api_error_message: true,
    message: { model, role: 'assistant', content: [{ type: 'text', text: 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)' }] },
    ...overrides,
  } as RawCliPayload);
  const outputsOf = (raw: RawCliPayload): Record<string, unknown>[] => {
    const outputs: Record<string, unknown>[] = [];
    const { host } = createHost();
    const emit = host.emit.bind(host);
    host.emit = (event: string, ...args: unknown[]) => { if (event === 'output') outputs.push(args[0] as Record<string, unknown>); return emit(event, ...args); };
    processClaudeAssistantMessage(host, { type: 'assistant', timestamp: 1 } as CliStreamMessage, raw);
    return outputs;
  };

  it.each([
    ['as its live stream spells it', reported()],
    ['as its saved transcript spells it', reported({ is_api_error_message: undefined, isApiErrorMessage: true })],
  ])('keeps its label on the text, %s', (_spelling, raw) => {
    expect(outputsOf(raw)).toEqual([expect.objectContaining({ type: 'assistant', metadata: { claudeApiErrorReply: true } })]);
  });

  it.each([
    ['the model wrote it', reported({}, 'claude-opus-4-1')],
    ['the flag is missing', reported({ is_api_error_message: undefined })],
    ['the error is not a server error', reported({ error: 'rate_limit' })],
  ])('does not label the text when %s', (_why, raw) => {
    expect(outputsOf(raw)).toEqual([expect.not.objectContaining({ metadata: expect.anything() })]);
  });
});

describe('claude assistant text is relayed unchanged (LT-1320)', () => {
  it('emits the provider text byte for byte', () => {
    const { host } = createHost();
    const outputs: { content: string }[] = [];
    const emit = host.emit.bind(host);
    host.emit = (event: string, ...args: unknown[]): boolean => {
      if (event === 'output') outputs.push(args[0] as { content: string });
      return emit(event, ...args);
    };
    const text = 'It fails because `subtract` is missing and `add` is not used. Once fixed, rerun.';
    const raw: RawCliPayload = { type: 'assistant', message: { content: [{ type: 'text', text }] } };

    processClaudeAssistantMessage(host, { type: 'assistant', timestamp: 1 } as CliStreamMessage, raw);

    expect(outputs.map(o => o.content)).toEqual([text]);
  });
});
