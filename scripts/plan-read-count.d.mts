/**
 * Types for the step-job plan read counter (consumed by its fixture spec; the script itself is plain ESM JavaScript).
 */

export interface PlanReadCount {
  /** True when the record's first instruction holds the words a step worker is given. */
  isStepJob: boolean;
  /** Reads of a `_plan.md` file with no line range that were not refused. */
  whole: number;
  /** Reads of a `_plan.md` file with an `offset` or `limit`. */
  byRange: number;
  /** Reads of a `_plan.md` file whose result was an error. */
  refused: number;
  /** Characters returned by all plan reads (0 for a refused read). */
  chars: number;
  /** True when the record edited or wrote a `_plan.md` file. */
  edited: boolean;
}

export declare function countPlanReads(path: string): Promise<PlanReadCount>;
export declare function planReadVerdict(
  stepJobs: number,
  withWholeRead: number,
): 'not-enough-data' | 'reads-whole-plan' | 'reads-by-range';
