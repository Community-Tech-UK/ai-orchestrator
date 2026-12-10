import { describe, expect, it } from 'vitest';
import { classifyTurnEnding } from './turn-ending-classifier';

describe('turn-ending corpus', () => {
  it.each([
    ['HTTP 401 unauthorized', 'auth'], ['payment required', 'billing'],
    ['context_length_exceeded', 'context_overflow'], ['quota exceeded', 'quota'],
    ['ContentFilterError', 'content_filter'], ['doom_loop', 'doom_loop'],
    ['ACP agent exited (1)', 'crash'], ['server_error', 'retryable'], ['server_overloaded', 'retryable'],
    ['Selected model is at capacity. Please try a different model.', 'retryable'], ['unrecognized failure', 'unknown_error'],
  ])('classifies %s without echoing source material into evidence', (error, reason) => {
    const result = classifyTurnEnding({ kind: 'error', error: `${error} PRIVATE_SOURCE_PLACEHOLDER` });
    expect(result.reason).toBe(reason);
    expect(result.evidence).not.toContain('PRIVATE_SOURCE_PLACEHOLDER');
    expect(result.evidence).toMatch(/^[a-z_]+$/);
  });

  it.each(['Prompt is too long', 'Autocompact is thrashing', 'Context limit reached'])(
    'classifies Claude\'s out-of-room message "%s" as context_overflow', (message) => {
      expect(classifyTurnEnding({ kind: 'error', error: message }))
        .toEqual({ reason: 'context_overflow', evidence: 'provider_context_error' });
    });

  it('keeps usage-limit signals as quota even when the text mentions a token limit', () => {
    expect(classifyTurnEnding({ kind: 'error', error: 'rate limit: token limit per minute exceeded' }).reason).toBe('quota');
    expect(classifyTurnEnding({ kind: 'error', error: 'token limit exceeded', metadata: { statusCode: 429 } }).reason).toBe('quota');
    expect(classifyTurnEnding({ kind: 'error', error: 'token limit exceeded', metadata: { quota: { exhausted: true } } }).reason).toBe('quota');
    expect(classifyTurnEnding({ kind: 'error', error: 'max output tokens reached' }).reason).toBe('unknown_error');
  });

  it('classifies a Codex exec turn that did work and then failed on model capacity as retryable', () => {
    const raw = [
      { type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: 'Checking the remaining files.' } },
      { type: 'error', message: 'Selected model is at capacity. Please try a different model.' },
      { type: 'turn.failed', error: { message: 'Selected model is at capacity. Please try a different model.' } },
    ].map((frame) => JSON.stringify(frame)).join('\n');
    expect(classifyTurnEnding({ kind: 'complete', text: 'Checking the remaining files.', raw }))
      .toMatchObject({ reason: 'retryable', evidence: 'provider_transient_error' });
  });

  it('keeps a Codex turn completed when a capacity error was recovered before turn.completed', () => {
    const raw = [
      { type: 'error', message: 'Selected model is at capacity. Please try a different model.' },
      { type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: 'Done.' } },
      { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } },
    ].map((frame) => JSON.stringify(frame)).join('\n');
    expect(classifyTurnEnding({ kind: 'complete', text: 'Done.', raw }).reason).toBe('completed');
  });

  it('honors native finish on old ACP end_turn and reads native Claude result fields', () => {
    expect(classifyTurnEnding({ kind: 'complete', metadata: { stopReason: 'end_turn', finish: 'length' } }).reason).toBe('max_output');
    const raw = [
      { type: 'assistant', message: { stop_reason: 'max_tokens' } },
      { type: 'assistant', parent_tool_use_id: 'child', message: { stop_reason: 'end_turn' } },
      { type: 'result', is_error: false },
    ].map((frame) => JSON.stringify(frame)).join('\n');
    expect(classifyTurnEnding({ kind: 'complete', raw }).reason).toBe('max_output');
    expect(classifyTurnEnding({ kind: 'complete', raw: JSON.stringify({ type: 'result', is_error: true, result: 'quota exceeded' }) }).reason).toBe('quota');
  });

  it.each(['finish', 'finish_reason', 'stopReason'])('recognizes MiMo repetition_truncation in %s without exposing thinking', (field) => {
    expect(classifyTurnEnding({ kind: 'complete', metadata: { [field]: 'repetition_truncation' } })).toEqual({
      reason: 'max_output', evidence: 'native_repetition_truncation', reasoningCollapsed: true,
    });
    expect(classifyTurnEnding({ kind: 'complete', metadata: { [field]: 'repetition_truncation' },
      text: 'The requested work is complete.', outputTokens: 20 })).toMatchObject({
      reason: 'max_output', visibleAnswerComplete: true, autoContinueSuppressed: true,
    });
  });

  it('marks content-filter provenance only when a read was observed', () => {
    const input = { kind: 'complete' as const, metadata: { stopReason: 'refusal' } };
    expect(classifyTurnEnding(input)).not.toHaveProperty('contentFilterFromTool');
    expect(classifyTurnEnding({ ...input, lastToolReadLike: true })).toMatchObject({ contentFilterFromTool: true });
  });

  it('suppresses collapsed thinking recovery only with a measured finished answer and no open tools', () => {
    const input = { kind: 'complete' as const, text: 'The import is complete.', outputTokens: 20, thinking: [{ content: 'Hmm. '.repeat(40) }] };
    expect(classifyTurnEnding(input)).toMatchObject({ reason: 'max_output', reasoningCollapsed: true, visibleAnswerComplete: true, autoContinueSuppressed: true });
    expect(classifyTurnEnding({ ...input, outputTokens: 0 })).not.toHaveProperty('autoContinueSuppressed');
    expect(classifyTurnEnding({ ...input, hasOpenToolCall: true })).not.toHaveProperty('autoContinueSuppressed');
    expect(classifyTurnEnding({ ...input, text: 'I will inspect the import.' })).not.toHaveProperty('autoContinueSuppressed');
  });

  it('does not mistake narration, a cancelled response, or a tool boundary for an interrupted turn', () => {
    expect(classifyTurnEnding({ kind: 'complete', text: 'I fixed the auth token expired warning.' }).reason).toBe('completed');
    expect(classifyTurnEnding({ kind: 'complete', cancelled: true, metadata: { stopReason: 'max_tokens' } })).toMatchObject({ reason: 'completed', autoContinueSuppressed: true });
    expect(classifyTurnEnding({ kind: 'complete', metadata: { stopReason: 'tool_calls' } })).toMatchObject({ reason: 'completed', autoContinueSuppressed: true });
    expect(classifyTurnEnding({ kind: 'error', metadata: { parentSilent: true } }).reason).toBe('parent_silent');
    expect(classifyTurnEnding({ kind: 'error', error: { delegatedTimeLimit: true } })).toMatchObject({ reason: 'delegated_time_limit', evidence: 'delegated_task_ceiling_reached' });
  });

  it('requires explicit turn-scoped transcript proof before recovering a dangling tool result', () => {
    expect(classifyTurnEnding({ kind: 'complete', metadata: { danglingToolResult: true } }).reason).toBe('completed');
    expect(classifyTurnEnding({ kind: 'complete', metadata: { danglingToolResult: true, toolResultAwaitingReply: true } }).reason).toBe('dangling_tool_result');
  });

  it('classifies an end_turn that saturates the injected output cap as max_output', () => {
    expect(classifyTurnEnding({
      kind: 'complete',
      text: 'two thousand seven hundred ninety',
      metadata: { stopReason: 'end_turn' },
      outputTokens: 16_229,
      reasoningTokens: 155,
      combinedOutputTokenCap: 16_384,
    })).toMatchObject({ reason: 'max_output', evidence: 'budget_saturated' });
  });

  it('classifies a capped step spent entirely on reasoning as max_output even with no visible text', () => {
    expect(classifyTurnEnding({
      kind: 'complete',
      text: '',
      metadata: { stopReason: 'end_turn' },
      outputTokens: 1,
      reasoningTokens: 16_383,
      combinedOutputTokenCap: 16_384,
    })).toMatchObject({ reason: 'max_output', evidence: 'budget_saturated' });
  });

  it('classifies a reasoning-saturated final step as max_output after earlier finished narration', () => {
    // Usage covers the final step only; the text is narration from earlier tool steps.
    expect(classifyTurnEnding({
      kind: 'complete',
      text: 'I read the plan queue. Next I will check the first plan.',
      metadata: { stopReason: 'end_turn' },
      outputTokens: 0,
      reasoningTokens: 16_388,
      combinedOutputTokenCap: 16_384,
    })).toMatchObject({ reason: 'max_output', evidence: 'budget_saturated' });
  });

  it('prefers budget saturation over an unanswered tool result and reads the cap from adapter metadata', () => {
    expect(classifyTurnEnding({
      kind: 'complete',
      text: '',
      metadata: {
        stopReason: 'end_turn', danglingToolResult: true, toolResultAwaitingReply: true,
        outputTokens: 0, reasoningTokens: 32_000,
        generationBudget: { model: 'xiaomi-token-plan-ams/mimo-v2.6-pro', combinedOutputTokens: 32_000, reasoningBudgetSupported: false },
      },
    })).toMatchObject({ reason: 'max_output', evidence: 'budget_saturated' });
  });

  it('keeps a saturated step with a finished visible answer, an open tool call, or an error out of budget saturation', () => {
    const saturated = { metadata: { stopReason: 'end_turn' }, reasoningTokens: 16_000, combinedOutputTokenCap: 16_384 } as const;
    expect(classifyTurnEnding({ ...saturated, kind: 'complete', text: 'The plan is implemented.', outputTokens: 384 }))
      .toMatchObject({ reason: 'completed', evidence: 'provider_completed' });
    expect(classifyTurnEnding({ ...saturated, kind: 'complete', text: '', outputTokens: 384, hasOpenToolCall: true }))
      .toMatchObject({ reason: 'completed' });
    expect(classifyTurnEnding({ ...saturated, kind: 'error', outputTokens: 384, error: 'Interrupted by user' }))
      .toMatchObject({ reason: 'completed', evidence: 'client_cancelled' });
  });

  it('treats a turn Harness stopped on purpose as a deliberate end that nothing may continue', () => {
    const stop = Object.assign(new Error('Stopped by Harness: this turn passed 300M tokens.'), { stoppedByHarness: true, surfacedToUser: true });
    expect(classifyTurnEnding({ kind: 'error', error: stop, metadata: stop }))
      .toMatchObject({ reason: 'completed', evidence: 'harness_stop', autoContinueSuppressed: true });
    expect(classifyTurnEnding({ kind: 'error', error: new Error('Stopped by Harness: look-alike text') }).reason).toBe('unknown_error');
  });

  // LT-1148: once the stop error is serialised into an event only its `details` marker survives.
  it('treats a Harness stop carried only as event details as a deliberate end', () => {
    const details = { stoppedByHarness: { reason: 'turn-token-ceiling', tokens: 56_382, thresholdTokens: 40_000 } };
    expect(classifyTurnEnding({ kind: 'error', error: { message: 'Stopped by Harness: this turn passed 40K tokens.', willRetry: false }, metadata: { willRetry: false, details } }))
      .toMatchObject({ reason: 'completed', evidence: 'harness_stop', autoContinueSuppressed: true });
    expect(classifyTurnEnding({ kind: 'error', error: 'provider failed', metadata: { details: { stoppedByHarness: { reason: 'other', tokens: 1, thresholdTokens: 1 } } } }).reason)
      .toBe('unknown_error');
  });

  it('reads saturation usage and open tool calls from adapter metadata when inputs omit them', () => {
    const generationBudget = { model: 'xiaomi-token-plan-ams/mimo-v2.6-pro', combinedOutputTokens: 32_000, reasoningBudgetSupported: false };
    const metadata = { stopReason: 'end_turn', outputTokens: 0, reasoningTokens: 32_000, generationBudget };
    expect(classifyTurnEnding({ kind: 'complete', text: 'Done.', metadata }))
      .toMatchObject({ reason: 'max_output', evidence: 'budget_saturated' });
    expect(classifyTurnEnding({ kind: 'complete', text: 'Done.', metadata: { ...metadata, hasOpenToolCall: true } }).reason)
      .toBe('completed');
  });

  it.each([
    [{ stopReason: 'error' }, 'unknown_error'],
    [{ stopReason: 'end_turn', error: 'provider failed' }, 'unknown_error'],
    [{ stopReason: 'end_turn', completionStatus: 'failed' }, 'unknown_error'],
    [{ stopReason: 'end_turn', is_error: true }, 'unknown_error'],
    [{ stopReason: 'end_turn', statusCode: 503 }, 'retryable'],
  ])('keeps a failed completion %o with saturated usage as %s', (metadata, reason) => {
    expect(classifyTurnEnding({
      kind: 'complete', text: '', metadata, outputTokens: 0, reasoningTokens: 32_000, combinedOutputTokenCap: 32_000,
    }).reason).toBe(reason);
  });

  it('keeps an empty end_turn under the cap out of budget saturation', () => {
    expect(classifyTurnEnding({
      kind: 'complete',
      text: '',
      metadata: { stopReason: 'end_turn' },
      outputTokens: 0,
      reasoningTokens: 9_000,
      combinedOutputTokenCap: 16_384,
    })).toMatchObject({ reason: 'completed', evidence: 'provider_completed' });
  });

  it('keeps an end_turn well under the cap as an ordinary completion', () => {
    expect(classifyTurnEnding({
      kind: 'complete',
      text: 'The requested summary is done.',
      metadata: { stopReason: 'end_turn' },
      outputTokens: 40,
      reasoningTokens: 0,
      combinedOutputTokenCap: 16_384,
    })).toMatchObject({ reason: 'completed', evidence: 'provider_completed' });
  });

  it('classifies a Claude user-interrupt result as a client cancellation', () => {
    const raw = JSON.stringify({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      result: 'Interrupted by user',
    });
    expect(classifyTurnEnding({ kind: 'complete', raw })).toEqual({
      reason: 'completed',
      evidence: 'client_cancelled',
      autoContinueSuppressed: true,
    });
  });

  it('maps native context ceilings and error codes before falling back to clean completion', () => {
    expect(classifyTurnEnding({ kind: 'complete', metadata: { stopReason: 'model_context_window_exceeded' } }).reason).toBe('context_overflow');
    expect(classifyTurnEnding({ kind: 'error', error: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) }).reason).toBe('truncated_transport');
    expect(classifyTurnEnding({ kind: 'complete', metadata: { stopReason: 'error' } }).reason).toBe('unknown_error');
  });
});
