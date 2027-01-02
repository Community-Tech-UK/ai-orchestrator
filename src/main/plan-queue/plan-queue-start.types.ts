/** What starting a Plan Queue run takes and gives back; shared by the coordinator and the functions that make a run. */
import type { PlanQueueKind, PlanQueueRunConfig, PlanQueueRunDto } from '@contracts/schemas/plan-queue';
import type { PlanQueueRoutingOverride, ResolvedRunRouting } from './plan-queue-routing';

export interface StartRunInput {
  parentInstanceId: string;
  kind: PlanQueueKind;
  workspaceCwd?: string;
  glob?: string;
  /** Exact file paths from the repository root, run in this order with no readiness check. Not with a `glob`. */
  documents?: string[];
  config?: Partial<PlanQueueRunConfig>;
  /** Per-run provider/account choices (`plan_queue_start`), used where James saved none. */
  routing?: PlanQueueRoutingOverride;
  /** The blocked repair this run builds the missing prerequisite for; the queue sets it, saved with the run (plan-queue-set-aside-prerequisites.ts). */
  correctsRepairId?: string;
  /** Called after the last wait and before anything is written; throws when the caller may no longer start it. */
  recheck?: () => void;
}
export interface StartRunResult {
  run: PlanQueueRunDto;
  /** Documents already owned by another active run. */
  excluded: string[];
  /** Roles whose per-run choice gave way to James's saved list. */
  routingSetAside: ResolvedRunRouting['setAside'];
  /** Account-rule effects on the run's starting route (see `ResolvedRunRouting.accountNotes`). */
  accountNotes: string[];
  /** Gates the caller passed that the folder's saved checklist replaced. */
  checklistSetAside: boolean;
  /** Files a nightly live-check run left out, with the reason for each; absent for every other run. */
  leftOut?: { path: string; reason: string }[];
  /** The named `documents` that matched no file of the run's kind, letter for letter; absent for a run started with no named files. */
  notFound?: string[];
}
