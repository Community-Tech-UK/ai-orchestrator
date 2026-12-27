import type { LoopState } from '../../shared/types/loop.types';
import { isFinishedAwaitingSignOff, loopPauseForYou } from '../../shared/attention/loop-pause';

export function pauseLoopGlobalClock(state: LoopState, now = Date.now()): boolean {
  if (state.globalPauseClock?.pausedAt !== undefined) return false;
  state.globalPauseClock = { pausedMs: state.globalPauseClock?.pausedMs ?? 0, pausedAt: now };
  return true;
}

export function resumeLoopGlobalClock(state: LoopState, now = Date.now()): boolean {
  const clock = state.globalPauseClock;
  if (clock?.pausedAt === undefined) return false;
  state.globalPauseClock = { pausedMs: clock.pausedMs + Math.max(0, now - clock.pausedAt) };
  return true;
}

/**
 * Runs saved before the clock stopped for a sign-off: stop it at the end of the last round, when the wait began. A
 * Harness restart may already have stopped it later than that; a finished run had nothing left to run after its round,
 * so its stop is moved back too.
 */
export function backfillSignOffClock(state: LoopState): boolean {
  const waitBegan = state.lastIteration?.endedAt;
  if (!waitBegan || loopPauseForYou(state, state.pauseSignalId) !== 'sign-off') return false;
  const pausedAt = state.globalPauseClock?.pausedAt;
  if (pausedAt !== undefined && (pausedAt <= waitBegan || !isFinishedAwaitingSignOff(state, state.pauseSignalId))) return false;
  state.globalPauseClock = { pausedMs: state.globalPauseClock?.pausedMs ?? 0, pausedAt: waitBegan };
  return true;
}
