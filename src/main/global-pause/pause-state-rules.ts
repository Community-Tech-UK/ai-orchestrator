import type { GlobalPauseState } from '@contracts/schemas/global-pause';

/** Saved work that Resume can put back: a saved pause, one a restart cut short while resuming, or one that stopped partway. */
export function pauseCanResume(state: GlobalPauseState): boolean {
  return state.phase === 'ready' || (state.phase === 'resuming' && state.resumeInterrupted) || state.collectionFailed === true;
}

/** A pause is already in place or under way, so a new pause request has nothing to do. A failed one can be tried again. */
export function pauseAlreadyInPlace(state: GlobalPauseState): boolean {
  return (state.phase === 'collecting' && state.collectionFailed !== true) || state.phase === 'ready' || state.phase === 'resuming';
}
