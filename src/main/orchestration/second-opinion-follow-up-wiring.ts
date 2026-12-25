import { getSettingsManager } from '../core/config/settings-manager';
import { getInstanceProviderLimitHandler, type InstanceProviderLimitHandler } from '../instance/instance-provider-limit-handler';
import type { SecondOpinionFollowUpExternals } from '../instance/instance-second-opinion-follow-up';
import { getCrossModelReviewService, type CrossModelReviewService } from './cross-model-review-service';

/** What the automatic send of a second opinion's concerns needs from the rest of the app. */
export function createSecondOpinionFollowUpExternals(
  review: Pick<CrossModelReviewService, 'on' | 'off' | 'markFollowUpSent'> = getCrossModelReviewService(),
  isEnabled: () => boolean = () => getSettingsManager().get('crossModelReviewAutoSendConcerns'),
  limits: Pick<InstanceProviderLimitHandler, 'isParked' | 'accountMoveSettled'> = getInstanceProviderLimitHandler(),
): SecondOpinionFollowUpExternals {
  return {
    reviews: review,
    enabled: isEnabled,
    sent: ({ id, instanceId }) => review.markFollowUpSent(instanceId, id),
    heldByProviderLimit: (instanceId) => limits.isParked(instanceId) || limits.accountMoveSettled(instanceId) !== null,
  };
}
