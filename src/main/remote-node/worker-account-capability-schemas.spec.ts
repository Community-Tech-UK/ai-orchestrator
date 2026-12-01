import { describe, expect, it } from 'vitest';
import { WorkerSignInsSchema } from './worker-account-capability-schemas';

describe('WorkerSignInsSchema', () => {
  it('accepts every state a computer reports, with the end date where the tool gives one', () => {
    const entries = (['signed-in', 'signed-out', 'expired', 'expiring', 'unknown'] as const)
      .map((state) => ({ provider: 'claude' as const, profileId: 'legacy', state, ...(state === 'expiring' ? { expiresAt: 1_800_000_000_000 } : {}) }));
    expect(WorkerSignInsSchema.parse(entries)).toEqual(entries);
  });

  it('drops a malformed report instead of rejecting the heartbeat', () => {
    expect(WorkerSignInsSchema.parse([{ provider: 'claude', profileId: 'legacy', state: 'signed-in', expiresAt: -1 }])).toBeUndefined();
    expect(WorkerSignInsSchema.parse([{ provider: 'codex', profileId: 'legacy', state: 'half-signed-in' }])).toBeUndefined();
  });
});
