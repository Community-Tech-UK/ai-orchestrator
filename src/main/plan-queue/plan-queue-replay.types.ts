/**
 * The replay set: past jobs saved so that they can be run again, and the runs of them. The stand-alone runner imports
 * these types, so this file takes only types from the app.
 */
import type { PlanQueueFinding, PlanQueueParkReason } from '@contracts/schemas/plan-queue';
import type { PlanQueueGateReceipt } from './plan-queue-gate-receipts';

/** `review`: the Reviewer alone. `first`: a worker's first round, then its check. `fix`: a fix round, then the Reviewer. */
export type ReplayStage = 'review' | 'first' | 'fix';

/** The fields of a gate receipt that the Reviewer's prompt shows. No output tail is kept. */
export type ReplayReceipt = Pick<PlanQueueGateReceipt,
  'command' | 'head' | 'exitCode' | 'durationMs' | 'timedOut' | 'classification' | 'baseline'>;

export interface ReplayCase {
  id: string;
  sourceItemId: string;
  role: 'failure' | 'control';
  /** The kind of mistake the first check found; '' for a control. */
  kind: string;
  checkKind: 'review' | 'gate' | 'set-aside' | 'none';
  /** Never given to the improver. */
  heldBack: boolean;
  status: 'candidate' | 'in-set' | 'dropped';
  /** From the repository root. */
  documentPath: string;
  step: number | null;
  startCommit: string;
  planText: string;
  openBoxes: string[];
  /** `startCommit` to the reviewed commit. Null when there is none, or it was too big to keep. */
  patch: string | null;
  findings: PlanQueueFinding[];
  gateCommand: string | null;
  receipts: ReplayReceipt[];
  /** How the job ended; null until it has. */
  outcome: string | null;
  secondReview: 'passed' | 'failed' | null;
  createdAt: number;
  updatedAt: number;
}

/** What the caller knows of a case. The store decides its id, its status and whether it is held back. */
export type ReplayCaseInput = Omit<ReplayCase,
  'id' | 'heldBack' | 'status' | 'outcome' | 'secondReview' | 'createdAt' | 'updatedAt'>;

export type ReplayAddResult =
  | { outcome: 'saved'; id: string }
  | { outcome: 'not-saved'; reason: 'already' | 'too-big' | 'kind-full' | 'set-full' };

export type ReplayRunState = 'running' | 'finished' | 'stopped' | 'failed';

export interface ReplayRun {
  id: string;
  stage: ReplayStage;
  /** 'main', 'without:review-advice' or 'candidate:<change id>'. */
  arm: string;
  fingerprint: string;
  state: ReplayRunState;
  /** Why it stopped or failed: a fixed code, never case text. */
  note: string | null;
  /** How many cases the run was given. */
  cases: number;
  tokens: number;
  startedAt: number;
  endedAt: number | null;
}

export interface ReplayResultRow {
  caseId: string;
  /** Null when the case did not run. */
  good: boolean | null;
  verdict: 'PASS' | 'FAIL' | null;
  tokens: number;
  /** A fixed code. */
  note: string | null;
}

export const MAX_FAILURE_CASES = 20;
export const MAX_PER_KIND = 2;
export const MAX_CONTROLS = 6;
export const MAX_PLAN_BYTES = 200_000;
export const MAX_PATCH_BYTES = 300_000;

/** The reasons a job is set aside for what its worker did. */
export const REPLAY_SET_ASIDE_REASONS = [
  'round-limit', 'no-progress', 'stuck-on-same-finding', 'worker-error',
] as const satisfies readonly PlanQueueParkReason[];
