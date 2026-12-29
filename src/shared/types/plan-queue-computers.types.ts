/**
 * What the Plan Queue needs to know about each computer that might run a job
 * (docs/plans/2026-11-08-plan-queue-jobs-on-other-computers_plan.md, stages 3.2 and 4).
 *
 * The Computers page writes these; `PlanQueueJobPlacement` (src/main/plan-queue/remote/) reads them.
 */
import type { WorkerNodeSignIn } from './worker-node.types';

/** One computer's Plan Queue settings and the project checks it has passed. */
export interface QueueJobComputer {
  /** The paired computer's node id. */
  nodeId: string;
  /** What people call it: "the Windows PC". Used in every sentence that names where a job runs. */
  label: string;
  /** Off until James turns it on. */
  takesJobs: boolean;
  /** Paused on the Computers page: it gets no new job. */
  paused: boolean;
  /** At most this many jobs at once, counted apart from this Mac's own limit. Default 2. */
  jobsAtOnce: number;
  /** Results of the per-project check, by project key (`queueProjectKey`). */
  projects: Record<string, QueueJobProjectCheck>;
}

export const PROJECT_CHECK_FAILURES = ['unsupported', 'missing-script', 'install', 'failed', 'timeout', 'folder', 'revision'] as const;

export interface QueueJobProjectCheck {
  /** Older saved results predate revision checks. */
  revision?: string;
  failure?: typeof PROJECT_CHECK_FAILURES[number];
  ok: boolean;
  checkedAt: number;
  /** Plain words when `ok` is false. */
  problem: string | null;
  /** What the check measured, for the page: "Checks took 43 s; a job folder's dependencies took 0.2 s." */
  summary: string;
}

/**
 * What `list_remote_nodes` says about Plan Queue jobs on one computer: the facts placement decides from, for an agent
 * that can't open the Computers page. Read only, and no sign-in's address, expiry or folder.
 */
export interface PlanQueueJobsToolInfo extends Pick<QueueJobComputer, 'label' | 'takesJobs' | 'paused' | 'jobsAtOnce'> {
  /** 1 when the computer's Harness can hold a job. Absent from an older worker, and while it is disconnected. */
  queueJobs?: 1;
  /** Claude and Codex accounts, as placement reads them. Absent until the computer reports them, and while disconnected. */
  signIns?: Pick<WorkerNodeSignIn, 'provider' | 'profileId' | 'state'>[];
  /** 1 when it can hold one-year Claude tokens: an account switched to its token runs there even when not listed. */
  claudeToken?: 1;
  projectChecks: ({ project: string } & Omit<QueueJobProjectCheck, 'problem'>)[];
}

/** Where placement reads the computers, in the Computers page's order. */
export interface QueueJobComputerSource {
  /** Every paired computer, in the Computers page's order. */
  list(): QueueJobComputer[];
}

/** The default for "jobs at once". */
export const DEFAULT_QUEUE_JOBS_AT_ONCE = 2;
