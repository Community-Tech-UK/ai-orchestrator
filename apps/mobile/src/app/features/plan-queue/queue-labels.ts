import type { MobilePlanQueueItemState } from '../../core/models';

export function itemLabel(state: MobilePlanQueueItemState): string {
  switch (state) {
    case 'needs-answer': return 'needs an answer';
    case 'awaiting-slot': return 'waiting for a place';
    case 'discovered': return 'found';
    case 'verifying': return 'checking';
    case 'landing': return 'merging';
    case 'landed': return 'merged';
    default: return state;
  }
}
