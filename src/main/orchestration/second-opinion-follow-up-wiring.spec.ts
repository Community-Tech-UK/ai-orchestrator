import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import type { CrossModelReviewService } from './cross-model-review-service';
import { createSecondOpinionFollowUpExternals } from './second-opinion-follow-up-wiring';

vi.mock('../core/config/settings-manager', () => ({ getSettingsManager: () => ({ get: () => true }) }));
vi.mock('./cross-model-review-service', () => ({ getCrossModelReviewService: () => { throw new Error('not used when a service is passed'); } }));

describe('second-opinion automatic send wiring', () => {
  it('listens on the review service, reads the setting each time, reports a send to the service and reads the limit hold', () => {
    const review = Object.assign(new EventEmitter(), { markFollowUpSent: vi.fn() });
    let on = false;
    let parked = false;
    let move: Promise<boolean> | null = null;
    const externals = createSecondOpinionFollowUpExternals(review as unknown as Pick<CrossModelReviewService, 'on' | 'off' | 'markFollowUpSent'>, () => on,
      { isParked: () => parked, accountMoveSettled: () => move });
    expect(externals.reviews).toBe(review);
    expect(externals.enabled()).toBe(false);
    on = true;
    expect(externals.enabled()).toBe(true);
    externals.sent({ id: 'review-1', instanceId: 'session' });
    expect(review.markFollowUpSent).toHaveBeenCalledWith('session', 'review-1');
    // Held while a limit parks the session, and while it is being moved to another account.
    expect(externals.heldByProviderLimit('session')).toBe(false);
    parked = true;
    expect(externals.heldByProviderLimit('session')).toBe(true);
    parked = false;
    move = Promise.resolve(true);
    expect(externals.heldByProviderLimit('session')).toBe(true);
  });
});
