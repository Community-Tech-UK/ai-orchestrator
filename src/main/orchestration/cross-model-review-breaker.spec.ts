import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CrossModelReviewService } from './cross-model-review-service';
import type { ReviewDispatchRequest } from './cross-model-review.types';
import { getCircuitBreakerRegistry } from '../core/circuit-breaker';

// The real circuit breaker: what is under test is how the review service sets it up.
const state = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('../cli/adapters/adapter-factory', () => ({ resolveCliType: async () => 'antigravity' }));
vi.mock('../providers/provider-runtime-service', () => ({ getProviderRuntimeService: () => ({ createAdapter: () => ({ sendMessage: state.send, terminate: async () => undefined }) }) }));
vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ getAll: () => ({ crossModelReviewModelByProvider: { antigravity: 'Gemini 3.8 Flash (Medium)' } }) }) }));
vi.mock('../core/system/provider-quota-service', () => ({ getProviderQuotaService: () => ({ getSnapshot: () => null }) }));

const REVIEW_MS = 20_000;
const dimension = { reasoning: 'ok', score: 4, issues: [] };
const APPROVAL = JSON.stringify({ correctness: dimension, completeness: dimension, security: dimension, consistency: dimension, overall_verdict: 'APPROVE', summary: 'ok' });

function review(id: string): Promise<unknown> {
  const request: ReviewDispatchRequest = { id, instanceId: 'instance-example', primaryProvider: 'claude', workingDirectory: '/repo', content: 'example', taskDescription: 'Review', reviewDepth: 'structured', timestamp: 1000, classification: { type: 'code', shouldReview: true, isComplex: false, complexityReasons: [], codeLineCount: 1, fileCount: 1, stepCount: 0 } };
  const service = CrossModelReviewService.getInstance() as unknown as { executeOneReview: (request: ReviewDispatchRequest, provider: string, timeout: number, signal: AbortSignal) => Promise<unknown> };
  return service.executeOneReview(request, 'antigravity', 120, new AbortController().signal);
}

/** Reviews that overlap, as they do when several chats finish close together. */
async function reviewTogether(count: number): Promise<PromiseSettledResult<unknown>[]> {
  const settled = Promise.allSettled(Array.from({ length: count }, (_, index) => review(`review-${index}`)));
  await vi.advanceTimersByTimeAsync(REVIEW_MS);
  return settled;
}

describe('a reviewer after several reviews within a minute', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    CrossModelReviewService._resetForTesting();
    getCircuitBreakerRegistry().destroy();
    state.send.mockReset();
    vi.useRealTimers();
  });

  it('stays in use when they all succeeded, however long they took', async () => {
    state.send.mockImplementation(() => new Promise(resolve => { setTimeout(() => resolve({ content: APPROVAL }), REVIEW_MS); }));

    const first = await reviewTogether(6);
    expect(first.map(result => result.status)).toEqual(Array(6).fill('fulfilled'));

    const [next] = await reviewTogether(1);
    expect(next).toMatchObject({ status: 'fulfilled', value: expect.objectContaining({ summary: 'ok' }) });
    expect(state.send).toHaveBeenCalledTimes(7);
  });

  it('is still left alone for a minute when they failed', async () => {
    state.send.mockImplementation(() => new Promise((_resolve, reject) => { setTimeout(() => reject(new Error('provider failed')), REVIEW_MS); }));

    await reviewTogether(5);
    await expect(review('review-refused')).rejects.toThrow("Circuit breaker 'cross-review-antigravity' is OPEN");
    expect(state.send).toHaveBeenCalledTimes(5);

    state.send.mockResolvedValue({ content: APPROVAL });
    await vi.advanceTimersByTimeAsync(59_000);
    await expect(review('review-too-soon')).rejects.toThrow('is OPEN');
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(review('review-later')).resolves.toMatchObject({ summary: 'ok' });
  });
});
