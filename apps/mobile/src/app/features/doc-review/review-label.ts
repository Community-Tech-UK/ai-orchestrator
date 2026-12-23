import type { MobileDocReviewStatus } from '../../core/models';

export function reviewLabel(status: MobileDocReviewStatus): string {
  switch (status) {
    case 'pending': return 'Waiting for your review';
    case 'approved': return 'Approved';
    case 'changes_requested': return 'Changes requested';
    case 'rejected': return 'Rejected';
  }
}
