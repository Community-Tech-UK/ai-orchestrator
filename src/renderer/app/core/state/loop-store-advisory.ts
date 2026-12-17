import { signal } from '@angular/core';
import type { FreshEyesFindingSummary } from '../services/ipc/loop-ipc.service';

export interface AdvisorySuggestionStore {
  /** Replace a run's suggestions; an empty list forgets them. */
  set: (loopRunId: string, suggestions: FreshEyesFindingSummary[]) => void;
  get: (loopRunId: string) => FreshEyesFindingSummary[];
}

/**
 * LT-1321: the optional suggestions an approving reviewer left, kept per run so the loop screen
 * can show them. Kept here, not in `loop.store.ts`, which is at its file-size ceiling.
 */
export function createAdvisorySuggestionStore(): AdvisorySuggestionStore {
  const byLoop = signal<Map<string, FreshEyesFindingSummary[]>>(new Map());
  return {
    set: (loopRunId, suggestions) => byLoop.update((current) => {
      const next = new Map(current);
      if (suggestions.length > 0) next.set(loopRunId, suggestions);
      else next.delete(loopRunId);
      return next;
    }),
    get: (loopRunId) => byLoop().get(loopRunId) ?? [],
  };
}
