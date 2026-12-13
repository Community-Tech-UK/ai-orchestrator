import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ReviewerPool } from './reviewer-pool';

vi.mock('../logging/logger', () => ({
  getLogger: () => ({
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

describe('ReviewerPool', () => {
  let pool: ReviewerPool;
  let now: number;

  beforeEach(() => {
    now = 1_700_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    pool = new ReviewerPool();
    pool.setAvailable(['antigravity', 'codex', 'copilot']);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('selectReviewers', () => {
    it('selects up to maxReviewers excluding primary provider', () => {
      const selected = pool.selectReviewers('claude', 2);
      expect(selected).toHaveLength(2);
      expect(selected).not.toContain('claude');
    });

    it('round-robins across selections', () => {
      const first = pool.selectReviewers('claude', 2);
      const second = pool.selectReviewers('claude', 2);
      expect(first[0]).not.toBe(second[0]);
    });

    it('returns fewer if not enough reviewers available', () => {
      pool.setAvailable(['antigravity']);
      const selected = pool.selectReviewers('claude', 2);
      expect(selected).toHaveLength(1);
    });

    it('returns empty array if no reviewers available', () => {
      pool.setAvailable([]);
      const selected = pool.selectReviewers('claude', 2);
      expect(selected).toHaveLength(0);
    });

    it('excludes rate-limited reviewers', () => {
      pool.markRateLimited('antigravity');
      const selected = pool.selectReviewers('claude', 3);
      expect(selected).not.toContain('antigravity');
    });

    it('excludes the primary provider', () => {
      const selected = pool.selectReviewers('antigravity', 3);
      expect(selected).not.toContain('antigravity');
    });

    it('excludes reviewers already attempted for the current review', () => {
      const selected = pool.selectReviewers('claude', 3, ['antigravity', 'codex']);
      expect(selected).toEqual(['copilot']);
    });

    it('selects the first N reviewers in the configured priority order', () => {
      const selected = pool.selectReviewers('claude', 2, [], ['copilot', 'antigravity', 'codex']);
      expect(selected).toEqual(['copilot', 'antigravity']);
    });

    it('keeps configured order deterministic across repeated selections', () => {
      const first = pool.selectReviewers('claude', 2, [], ['copilot', 'antigravity', 'codex']);
      const second = pool.selectReviewers('claude', 2, [], ['copilot', 'antigravity', 'codex']);
      expect(first).toEqual(['copilot', 'antigravity']);
      expect(second).toEqual(['copilot', 'antigravity']);
    });

    it('falls through to the next configured reviewer when earlier ones are excluded', () => {
      const selected = pool.selectReviewers('claude', 1, ['copilot'], ['copilot', 'antigravity', 'codex']);
      expect(selected).toEqual(['antigravity']);
    });

    it('ranks unlisted reviewers after configured ones', () => {
      const selected = pool.selectReviewers('claude', 3, [], ['copilot']);
      expect(selected[0]).toBe('copilot');
      expect(selected).toContain('antigravity');
      expect(selected).toContain('codex');
    });
  });

  describe('failover', () => {
    it('marks reviewer unavailable after 3 consecutive failures', () => {
      pool.recordFailure('antigravity');
      pool.recordFailure('antigravity');
      pool.recordFailure('antigravity');
      const selected = pool.selectReviewers('claude', 3);
      expect(selected).not.toContain('antigravity');
    });

    it('resets failure count on success', () => {
      pool.recordFailure('antigravity');
      pool.recordFailure('antigravity');
      pool.recordSuccess('antigravity');
      pool.recordFailure('antigravity');
      const selected = pool.selectReviewers('claude', 3);
      expect(selected).toContain('antigravity');
    });

    it('keeps failed reviewers out of rotation until the cooldown expires', () => {
      pool.recordFailure('antigravity');
      pool.recordFailure('antigravity');
      pool.recordFailure('antigravity');

      pool.setAvailable(['antigravity', 'codex', 'copilot']);
      expect(pool.selectReviewers('claude', 3)).not.toContain('antigravity');

      vi.setSystemTime(now + 5 * 60_000 + 1);
      pool.setAvailable(['antigravity', 'codex', 'copilot']);
      expect(pool.selectReviewers('claude', 3)).toContain('antigravity');
    });
  });

  describe('rate limit recovery', () => {
    it('recovers rate-limited reviewer after cooldown', () => {
      pool.markRateLimited('antigravity', 0);
      pool.checkRateLimitRecovery();
      const selected = pool.selectReviewers('claude', 3);
      expect(selected).toContain('antigravity');
    });
  });

  describe('availability recovery', () => {
    it('only restores failed reviewers after the next availability refresh', () => {
      pool.recordFailure('antigravity');
      pool.recordFailure('antigravity');
      pool.recordFailure('antigravity');

      vi.setSystemTime(now + 5 * 60_000 + 1);
      pool.checkAvailabilityRecovery();
      expect(pool.selectReviewers('claude', 3)).not.toContain('antigravity');

      pool.setAvailable(['antigravity', 'codex', 'copilot']);

      expect(pool.selectReviewers('claude', 3)).toContain('antigravity');
    });
  });

  describe('getStatus', () => {
    it('returns status of all reviewers', () => {
      const status = pool.getStatus();
      expect(status).toHaveLength(3);
      expect(status.every(r => r.available)).toBe(true);
    });
  });

  describe('hasAvailableReviewers', () => {
    it('returns true when reviewers are available', () => {
      expect(pool.hasAvailableReviewers('claude')).toBe(true);
    });

    it('returns false when all are rate-limited', () => {
      pool.markRateLimited('antigravity');
      pool.markRateLimited('codex');
      pool.markRateLimited('copilot');
      expect(pool.hasAvailableReviewers('claude')).toBe(false);
    });
  });
});
