import { describe, expect, it } from 'vitest';
import type { PlanQueueRouting } from '@contracts/schemas/plan-queue';
import { upgradePlanQueueRouting } from './plan-queue-routing-upgrade';
import {
  dropRetiredProviderFavorites,
  dropRetiredProviderFromList,
  dropRetiredProviderKey,
  isRetiredGeminiProviderId,
  migrateRetiredLoopConfig,
  migrateRetiredProviderList,
  migrateRetiredProviderRoutes,
  migrateRetiredProviderSelection,
} from './retired-gemini-provider';

describe('retired Gemini CLI saved values', () => {
  it('recognises the removed CLI ids and leaves model names alone', () => {
    expect(['gemini', ' Gemini ', 'gemini-cli'].every(isRetiredGeminiProviderId)).toBe(true);
    expect(['antigravity', 'gemini-3-flash-preview', '', null, 3].some(isRetiredGeminiProviderId)).toBe(false);
  });

  it('moves a list of choices to Antigravity without a duplicate, and only drops exclusions, records and favourites', () => {
    expect(migrateRetiredProviderList(['claude', 'gemini', 'codex'])).toEqual(['claude', 'antigravity', 'codex']);
    expect(migrateRetiredProviderList(['gemini', 'antigravity'])).toEqual(['antigravity']);
    expect(dropRetiredProviderFromList(['gemini', 'codex'])).toEqual(['codex']);
    expect(dropRetiredProviderKey({ gemini: 'gemini-3-flash-preview', codex: 'gpt' })).toEqual({ codex: 'gpt' });
    expect(dropRetiredProviderFavorites(['gemini:gemini-3-flash-preview', 'codex:gpt'])).toEqual(['codex:gpt']);
  });

  it('drops a Gemini CLI model id with the provider, and keeps an Antigravity model label', () => {
    expect(migrateRetiredProviderSelection({ provider: 'gemini', model: 'gemini-3-flash-preview', prompt: 'x' }))
      .toEqual({ provider: 'antigravity', prompt: 'x' });
    expect(migrateRetiredProviderSelection({ provider: 'gemini', model: 'Gemini 3.8 Flash (High)' }))
      .toEqual({ provider: 'antigravity', model: 'Gemini 3.8 Flash (High)' });
    const kept = { provider: 'claude', model: 'opus' };
    expect(migrateRetiredProviderSelection(kept)).toBe(kept);
  });

  it('keeps one Antigravity route', () => {
    expect(migrateRetiredProviderRoutes([{ provider: 'gemini' }, { provider: 'antigravity', model: 'A' }]))
      .toEqual([{ provider: 'antigravity', model: 'A' }]);
    expect(migrateRetiredProviderRoutes([{ provider: 'gemini' }, { provider: 'gemini' }, { provider: 'codex' }]))
      .toEqual([{ provider: 'antigravity' }, { provider: 'codex' }]);
  });

  it('moves every provider choice in a loop config, and returns the same object when there is none', () => {
    expect(migrateRetiredLoopConfig({
      provider: 'gemini',
      failover: { providers: ['gemini', 'codex'] },
      completion: { crossModelReview: { reviewers: ['gemini', 'antigravity'], pingPong: { reviewerProvider: 'gemini' } } },
    })).toEqual({
      provider: 'antigravity',
      failover: { providers: ['antigravity', 'codex'] },
      completion: { crossModelReview: { reviewers: ['antigravity'], pingPong: { reviewerProvider: 'antigravity' } } },
    });
    const kept = { provider: 'claude', completion: {} };
    expect(migrateRetiredLoopConfig(kept)).toBe(kept);
  });

  it('reads Plan Queue routing saved with the removed CLI, in the old and the ranked shape', () => {
    const old = { worker: { provider: 'gemini' }, verifiers: [{ provider: 'gemini' }, { provider: 'claude' }] };
    expect(upgradePlanQueueRouting(old as never)).toEqual({
      workers: [{ provider: 'antigravity' }],
      verifiers: [{ provider: 'antigravity' }, { provider: 'claude' }],
    });
    const current = { workers: [{ provider: 'claude' }], verifiers: [] } as unknown as PlanQueueRouting;
    expect(upgradePlanQueueRouting(current)).toBe(current);
  });
});
