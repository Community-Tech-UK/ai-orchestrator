import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LoopState } from '../../shared/types/loop.types';

const resolver = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock('./invocation-model-resolver', () => ({
  promptRoutedLoopModels: () => null,
  resolveModelForInvocation: (args: { payloadModel?: string }) => {
    resolver.calls.push(args);
    return args.payloadModel ?? 'automation-default';
  },
}));

import { _resetLoopQuotaModelForTesting, resolveLoopQuotaModel, setLoopLiveChatModelReader } from './loop-quota-model';

function loop(config: Partial<LoopState['config']>): LoopState {
  return { id: 'loop-1', chatId: 'chat-1', config: { provider: 'claude', workspaceCwd: '/w', initialPrompt: 'goal', ...config } } as unknown as LoopState;
}

describe('resolveLoopQuotaModel (LT-1244)', () => {
  afterEach(() => {
    _resetLoopQuotaModelForTesting();
    resolver.calls.length = 0;
  });

  it("uses the chat's live model for an unpinned same-session loop, which borrows that session", () => {
    setLoopLiveChatModelReader((chatId) => (chatId === 'chat-1' ? 'sonnet' : null));
    expect(resolveLoopQuotaModel(loop({}))).toBe('sonnet');
    expect(resolveLoopQuotaModel(loop({ contextStrategy: 'same-session' }))).toBe('sonnet');
  });

  it('uses the loop model when the loop runs its own session', () => {
    setLoopLiveChatModelReader(() => 'sonnet');
    expect(resolveLoopQuotaModel(loop({ model: 'claude-fable-5-2' }))).toBe('claude-fable-5-2');
    expect(resolveLoopQuotaModel(loop({ contextStrategy: 'fresh-child' }))).toBe('automation-default');
    expect(resolveLoopQuotaModel(loop({ executionCwd: '/w/.worktrees/loop' }))).toBe('automation-default');
  });

  it('resolves the loop default when the chat has no live session or reports "default"', () => {
    expect(resolveLoopQuotaModel(loop({}))).toBe('automation-default');
    setLoopLiveChatModelReader(() => 'default');
    expect(resolveLoopQuotaModel(loop({}))).toBe('automation-default');
  });

  it('is unknown for other providers and when the lookup fails', () => {
    expect(resolveLoopQuotaModel(loop({ provider: 'codex' }))).toBeNull();
    setLoopLiveChatModelReader(() => { throw new Error('instance manager gone'); });
    expect(resolveLoopQuotaModel(loop({}))).toBeNull();
  });
});
