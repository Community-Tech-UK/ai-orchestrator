export interface PlanQueueSpend { tokens: number; costUsd: number; exactUsd: number; unpricedTokens?: number }
export interface PlanQueueSpendEntry {
  id: string; runId: string; itemId: string | null; role: string; round: number | null;
  provider: string | null; model: string | null; processed: number; output: number;
  costUsd: number | null; costBasis: 'exact' | 'estimated' | 'unknown'; createdAt: number;
}
import type {
  PlanQueueItemState,
  PlanQueueKind,
  PlanQueueParkReason,
  PlanQueueQuestion,
  PlanQueueRunConfig,
  PlanQueueRunStatus,
  PlanQueueSourceKind,
  PlanQueueRoundActivity,
  PlanQueueRouteChoice,
  PlanQueueVerdict,
  PlanQueueWorkerReport,
} from '@contracts/schemas/plan-queue';

/** Where a job goes after two hours of waiting for usage (`plan-queue-usage-move.ts`), and which reviewers its check avoids. */
export interface PlanQueueUsageMove {
  /** The worker route the job starts on from then on, in place of the run's ranked workers. */
  worker?: PlanQueueRouteChoice;
  /** Checker providers this job's review stays off: they had no usage for two hours, their account could not start a session, or they refused the content. */
  avoidCheckers?: string[];
}

/**
 * What Harness's automatic retries and the Set aside agent keep with a job, apart from the round counters that a Resume
 * resets. Each count is the number of tries already made.
 */
export interface PlanQueueAutoState {
  /** Tries after a merge conflict. */
  mergeConflict?: number;
  /** Tries after whatever blocked a landing cleared. */
  blockerCleared?: number;
  /** Tries after a reviewer that would not start. */
  reviewerStart?: number;
  /** Resumes a Set aside agent has made. */
  agentResumes?: number;
  /** When a Set aside agent or the hourly sweep last looked at the job. */
  lookedAt?: number;
  /** The paths with uncommitted edits that got a landing set aside. */
  blockedPaths?: string[];
  /** The stronger worker chosen by default at the hand-over; a run's own choice is not copied here. */
  stepUp?: PlanQueueRouteChoice;
  /** The provider of a reviewer that would not start. */
  failedReviewer?: string;
  /** The provider the job's next review leaves out, for one try. */
  leftOutReviewer?: string;
}

/** The counts in `PlanQueueAutoState` that the store raises by one. */
export type PlanQueueAutoCount = 'mergeConflict' | 'blockerCleared' | 'reviewerStart' | 'agentResumes';

/** A change to some of a job's `PlanQueueAutoState`: `null` removes a key, and keys left out stay as they are. */
export type PlanQueueAutoStatePatch = { [Key in keyof PlanQueueAutoState]?: PlanQueueAutoState[Key] | null };

/** Settings the run overrode, with the value to put back and the value applied. */
export interface PlanQueueRelaxationSnapshot {
  entries: { key: string; original: unknown; applied: unknown }[];
}

export interface PlanQueueRun {
  spend?: PlanQueueSpend;
  id: string;
  parentInstanceId: string;
  /**
   * The parent's conversation thread. Instance ids change at every restart;
   * the thread is how the run finds its restored parent (plan-queue-parent.ts).
   */
  parentHistoryThreadId: string | null;
  kind: PlanQueueKind;
  workspaceCwd: string;
  status: PlanQueueRunStatus;
  config: PlanQueueRunConfig;
  relaxation: PlanQueueRelaxationSnapshot | null;
  /** Why the run has stopped starting new work after a shared failure; live work carries on. */
  holdReason?: string | null;
  workerProvider: string | null;
  workerModel: string | null;
  startedAt: number;
  endedAt: number | null;
}

export interface PlanQueueWorkerSession {
  provider: string;
  model: string | null;
  accountProfileId: string | null;
  providerSessionId: string;
  workingDirectory: string;
  recordedAt: number;
}

/**
 * A job whose work runs on another computer: which one, the last commit both sides hold, and the commit the current
 * turn started from (a collect is refused if this Mac's folder has moved since). Written at each exchange, so a
 * restart finds them.
 */
export interface PlanQueueRemoteJob {
  nodeId: string;
  /** How people name it ("the Windows PC"), kept so a sentence about it still reads right when it is away. */
  label: string;
  /** The job's branch there. The job's own branch is deleted when it lands, but the computer's copy still has to be named to remove it. */
  branch: string;
  lastExchangedCommit: string | null;
  turnStartCommit: string | null;
  /** The worker turn now running there, whose report file the job reads when the turn ends; null between turns. */
  turnId: string | null;
  /** Only true after a complete return and checkpoint. Older records require independent proof. */
  returned?: boolean;
  /** Planning files moved into the coordinator checkout. Remove them on the next approved preparation. */
  leftOut?: string[];
  /** Creation was dispatched but the session has not been acknowledged. Never overwrite this copy. */
  launchPending?: boolean;
  /** The session's id on this Mac. The computer doesn't know it. */
  instanceId?: string | null;
  /** The session's id on that computer, so it can be stopped there after a restart or a return from away. */
  sessionId?: string | null;
  /** When the computer was found away; the job carries on here after ten minutes. */
  awaySince?: number | null;
}

export interface PlanQueueItem {
  /**
   * The `## Step N` number when the plan runs as one job per step; null for a whole-document job. The step jobs of one
   * document share it within a run and go in order: each waits until the one before has landed.
   */
  section?: number | null;
  /**
   * A whole-plan job for a plan with no step left to run: it confirms the plan against the base branch and closes it, instead of
   * building anything. Not on the page's item shape.
   */
  closeIt?: boolean;
  /**
   * What Harness did with planning files the worker left in its work folder (moved to the main project folder, saved beside a
   * different copy, or could not be moved). Kept apart from `detail`, which the next status change clears, so it stays on the
   * page until the work is gone. Appended to at each checkpoint (`appendPlanningNote`).
   */
  planningNote?: string;
  roundActivity?: PlanQueueRoundActivity[];
  workerSession?: PlanQueueWorkerSession;
  /** Paused work retains its branch and pending next-turn instructions. */
  heldAt?: number | null;
  pendingInstruction?: string | null;
  spend?: PlanQueueSpend;
  id: string;
  runId: string;
  /**
   * The source's reference for the work (stored in the `document_path` column, a legacy name). For markdown it is the
   * absolute path of the document in the ROOT checkout (never the worktree); other code reaches it through the item's
   * work source (`plan-queue-work-sources.ts`).
   */
  sourceRef: string;
  /** Which source `sourceRef` belongs to. Written when the item is created. Absent (a fixture from before sources existed) means markdown. */
  sourceKind?: PlanQueueSourceKind;
  /**
   * The order the run works its items in (`plan-queue-sort-key.ts`). Written when the item is created and left alone by
   * every later save, so a stale snapshot cannot undo a re-prioritisation (which will have its own writer). Absent on a
   * fixture; '' on a row from before the column existed, which sorts first, in `created_at` order.
   */
  sortKey?: string;
  state: PlanQueueItemState;
  round: number;
  erroredRounds: number;
  /** Landing refusals (hook or active documents) since the item last landed or parked. */
  landingRefusals: number;
  /** Returns to the worker for a base-branch conflict or failed post-merge check since the item last landed or was resumed. */
  baseConflicts: number;
  /**
   * When a landing first found the root checkout's uncommitted code in its way, and which paths. Both are written only
   * while the state is `landing` (the store drops them on any other state). The paths are empty once the wait has
   * ended and a landing attempt is running; the time stays so the 24-hour limit is counted from the first wait.
   */
  landingWaitSince?: number | null;
  landingWaitPaths?: string[];
  /** Harness retried this landing by itself (step 3.2): anything a worker would fix sets it aside instead. Cleared off `landing`. */
  landingAutomatic?: boolean;
  /**
   * Set while a Land anyway lands: `by` follows "Landed without a verifier PASS" in the landed job's note, and `over` is
   * the overridden stop's own note, in plain words (never a reason code). Cleared off `landing`.
   */
  landAnyway?: { by: string; over?: string } | null;
  /** Set by Discard. The job stays parked but leaves the Set aside list. */
  discardedAt?: number | null;
  discardedBy?: string | null;
  /** When the reference keeping its work expires; null when none is held (see plan-queue-discard.ts). */
  discardRefExpiresAt?: number | null;
  branchName: string | null;
  worktreePath: string | null;
  baseCommit: string | null;
  /** Last coordinator safety commit on the item branch. */
  checkpointCommit: string | null;
  /** `main` tip the current verification is judging against. */
  verifiedMainCommit: string | null;
  landedCommit: string | null;
  workerInstanceId: string | null;
  verifierInstanceId: string | null;
  /** Provider and model the latest worker session ran on; checkers are chosen against them. */
  workerProvider?: string;
  workerModel?: string;
  /** Debugging port of the dev app a livetest worker launches; checked free when its worker starts. */
  livetestPort?: number | null;
  /** When the document was handed to the run's step-up worker; set once, never cleared. */
  steppedUpAt?: number | null;
  /** Set after two hours of waiting for usage: the worker route the job starts on from then on, and the checker providers its review stays off. */
  usageMove?: PlanQueueUsageMove;
  /**
   * Changed only by the store's `bumpAutoRetry` and `patchAutoState`: saving an existing job leaves it alone, so a copy
   * held in memory can be behind. Read the job again before acting on it.
   */
  autoRetries?: PlanQueueAutoState;
  question: PlanQueueQuestion | null;
  answer: string | null;
  parkReason: PlanQueueParkReason | null;
  detail: string | null;
  verdict: PlanQueueVerdict | null;
  /** The worker's completion report for its latest turn. Cleared when a worker turn starts, so a fix round never reuses it. */
  workerReport?: PlanQueueWorkerReport | null;
  /** Set while the job's work runs on another computer (docs/specs/2026-11-08-plan-queue-jobs-on-other-computers_spec_planned.md). */
  remote?: PlanQueueRemoteJob | null;
  createdAt: number;
  updatedAt: number;
}
