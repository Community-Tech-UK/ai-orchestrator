/**
 * Following set-aside jobs through to an outcome after James presses "Go with your recommendations".
 *
 * One request per project folder remembers the jobs that press covered. Everything here describes how those jobs stand
 * now: the page, the project's agent and the saved report all read the same rows.
 */
import { z } from 'zod';

const IdSchema = z.string().min(1).max(200);
const PathSchema = z.string().min(1).max(4000);

/** How one job stands. The words for each are in `src/shared/utils/plan-queue-set-aside-status.ts`. */
export const PlanQueueSetAsideStatusSchema = z.enum([
  'needs-you',
  'repairing', 'working', 'reviewing', 'merging', 'rechecking',
  'waiting-worker',
  'paused',
  'blocked', 'held-up',
  'investigating', 'not-attempted',
  'unknown',
  'merged-open-checks', 'stopped', 'landed', 'already-included',
]);

/** The one group each document is counted in, so a project's totals add up. */
export const PlanQueueSetAsideGroupSchema = z.enum([
  'needs-you', 'in-progress', 'waiting', 'paused', 'blocked', 'held-up', 'not-attempted', 'unknown',
  'checks-open', 'stopped', 'finished',
]);

/** What only a person can give. */
export const PlanQueueSetAsideNeedSchema = z.enum(['approval', 'decision', 'sign-in', 'device', 'live-check']);

export const PlanQueueSetAsideQuestionSchema = z.object({
  need: PlanQueueSetAsideNeedSchema,
  question: z.string().max(2000),
  /** What the agent recommends; null when the queue asks before an agent has looked. */
  recommendation: z.string().max(2000).nullable(),
  tried: z.string().max(2000).nullable(),
  /** What answering lets Harness do. */
  unlocks: z.string().max(2000).nullable(),
  itemIds: z.array(IdSchema).max(1000),
});

export const PlanQueueSetAsideRepairSchema = z.object({
  repairId: IdSchema,
  status: PlanQueueSetAsideStatusSchema,
  /** One plain sentence about where the repair stands. */
  text: z.string().max(2500),
  /** The checks of this job the repair is for. */
  checks: z.array(z.string().max(500)).max(40),
  /** False once every one of those checks passed or was withdrawn. */
  open: z.boolean(),
  /** The repair's own job, when it has one. */
  jobId: IdSchema.nullable(),
});

export const PlanQueueSetAsideJobSchema = z.object({
  itemId: IdSchema,
  runId: IdSchema,
  role: z.enum(['original', 'linked']),
  documentKey: z.string().max(4500),
  label: z.string().max(500),
  step: z.number().int().nullable(),
  attempt: z.enum(['latest', 'earlier']),
  status: PlanQueueSetAsideStatusSchema,
  reason: z.string().max(2500),
  /** What happens next, or what has to change first. */
  next: z.string().max(2500),
  /** Who acts next. */
  actor: z.enum(['you', 'agent', 'harness', 'nobody']),
  changedAt: z.number().int().nullable(),
  /** Still on the Set aside list. */
  onList: z.boolean(),
  repairs: z.array(PlanQueueSetAsideRepairSchema).max(64),
  /** Other things still open on this job, behind the headline. */
  others: z.array(z.string().max(2500)).max(64),
  /** Set when Harness has stopped trying by itself and pressing "Check again" would restart it. */
  canCheckAgain: z.boolean(),
});

export const PlanQueueSetAsideDocumentSchema = z.object({
  key: z.string().max(4500),
  label: z.string().max(500),
  status: PlanQueueSetAsideStatusSchema,
  group: PlanQueueSetAsideGroupSchema,
  itemIds: z.array(IdSchema).max(1000),
});

const GroupCountsSchema = z.partialRecord(PlanQueueSetAsideGroupSchema, z.number().int().nonnegative());

export const PlanQueueSetAsideProgressSchema = z.object({
  workspaceCwd: PathSchema,
  requestId: IdSchema,
  generation: z.number().int().positive(),
  /** Only ever rises for a folder, across requests: an older snapshot can be told from a newer one. */
  revision: z.number().int().nonnegative(),
  state: z.enum(['open', 'stopped', 'finished']),
  startedAt: z.number().int(),
  endedAt: z.number().int().nullable(),
  agent: z.object({
    instanceId: IdSchema.nullable(),
    /** Its conversation, which a session reopened from History keeps under a new id. */
    threadId: z.string().max(500).nullable(),
    status: z.enum(['none', 'starting', 'working', 'asking', 'idle', 'failed', 'gone']),
    /** The latest thing that went wrong with starting or messaging the agent, until it is put right. */
    problem: z.string().max(2000).nullable(),
  }),
  /** Documents that were set aside at the press, by group. The counts add up to `documents.length`. */
  counts: GroupCountsSchema,
  jobs: z.array(PlanQueueSetAsideJobSchema).max(2000),
  documents: z.array(PlanQueueSetAsideDocumentSchema).max(2000),
  /** Repairs and corrective work started for them, counted apart from the original documents. */
  linked: z.object({ jobs: z.number().int().nonnegative(), counts: GroupCountsSchema }),
  questions: z.array(PlanQueueSetAsideQuestionSchema).max(1000),
});

/** Every project James has asked Harness to follow; one that could not be read says so instead of vanishing. */
export const PlanQueueSetAsideProjectSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), progress: PlanQueueSetAsideProgressSchema }),
  z.object({ ok: z.literal(false), workspaceCwd: PathSchema, message: z.string().max(2000) }),
]);

export const PlanQueueSetAsideStartResultSchema = z.object({
  workspaceCwd: PathSchema,
  /** `joined` added jobs to work already under way; `already-active` found nothing new to add. */
  outcome: z.enum(['started', 'joined', 'already-active', 'paused', 'empty', 'failed']),
  jobs: z.number().int().nonnegative(),
  added: z.number().int().nonnegative(),
  instanceId: IdSchema.nullable(),
  message: z.string().max(2000).nullable(),
});

/** With no folder, every project that has set-aside work. */
export const PlanQueueStartSetAsideAgentPayloadSchema = z.object({ workspaceCwd: PathSchema.optional() }).strict();
export const PlanQueueSetAsideFolderPayloadSchema = z.object({ workspaceCwd: PathSchema }).strict();

/** Without `itemId`, every job of the project that Harness has stopped trying. */
export const PlanQueueSetAsideCheckAgainPayloadSchema = z.object({ workspaceCwd: PathSchema, itemId: IdSchema.optional() }).strict();

/** `plan_queue_set_aside` arguments. */
export const PlanQueueSetAsideArgsSchema = z.object({ offset: z.number().int().min(0).optional(), item_ids: z.array(IdSchema).min(1).max(40).optional() });

const reportText = z.string().trim().min(1).max(1500);
const ReportBase = {
  item_ids: z.array(IdSchema).min(1).max(40),
  explanation: reportText,
  evidence: reportText.optional(),
};

/** `plan_queue_set_aside_take_over` arguments: James told this session to sort out a project's Set aside list. */
export const PlanQueueSetAsideTakeOverArgsSchema = z.object({ workspace: z.string().trim().min(1).max(4096).optional() }).strict();

/** `plan_queue_set_aside_answer` arguments: what James said about a job that waits for him. */
export const PlanQueueSetAsideAnswerArgsSchema = z.object({
  item_id: IdSchema, answer: z.string().trim().min(1).max(2000), question: z.string().trim().min(1).max(8000),
}).strict();

/** `plan_queue_set_aside_report` arguments: why a job is still open, one entry per reason. */
export const PlanQueueSetAsideReportArgsSchema = z.object({
  reports: z.array(z.discriminatedUnion('outcome', [
    z.object({ ...ReportBase, outcome: z.literal('waiting-for-job'), waits_for_item_id: IdSchema }).strict(),
    z.object({ ...ReportBase, outcome: z.literal('cannot-observe'), changes_when: reportText }).strict(),
    z.object({ ...ReportBase, outcome: z.literal('needs-james'), need: PlanQueueSetAsideNeedSchema, question: reportText,
      recommendation: reportText, tried: reportText, unlocks: reportText }).strict(),
    z.object({ ...ReportBase, outcome: z.literal('cause-fixed'), fix_commit: z.string().trim().regex(/^[0-9a-f]{7,40}$/i, 'a commit hash') }).strict(),
  ])).min(1).max(40),
}).strict();

export type PlanQueueSetAsideStatus = z.infer<typeof PlanQueueSetAsideStatusSchema>;
export type PlanQueueSetAsideGroup = z.infer<typeof PlanQueueSetAsideGroupSchema>;
export type PlanQueueSetAsideNeed = z.infer<typeof PlanQueueSetAsideNeedSchema>;
export type PlanQueueSetAsideQuestion = z.infer<typeof PlanQueueSetAsideQuestionSchema>;
export type PlanQueueSetAsideRepair = z.infer<typeof PlanQueueSetAsideRepairSchema>;
export type PlanQueueSetAsideJob = z.infer<typeof PlanQueueSetAsideJobSchema>;
export type PlanQueueSetAsideDocument = z.infer<typeof PlanQueueSetAsideDocumentSchema>;
export type PlanQueueSetAsideProgress = z.infer<typeof PlanQueueSetAsideProgressSchema>;
export type PlanQueueSetAsideProject = z.infer<typeof PlanQueueSetAsideProjectSchema>;
export type PlanQueueSetAsideStartResult = z.infer<typeof PlanQueueSetAsideStartResultSchema>;
export type PlanQueueStartSetAsideAgentPayload = z.infer<typeof PlanQueueStartSetAsideAgentPayloadSchema>;
export type PlanQueueSetAsideFolderPayload = z.infer<typeof PlanQueueSetAsideFolderPayloadSchema>;
export type PlanQueueSetAsideCheckAgainPayload = z.infer<typeof PlanQueueSetAsideCheckAgainPayloadSchema>;
export type PlanQueueSetAsideArgs = z.infer<typeof PlanQueueSetAsideArgsSchema>;
export type PlanQueueSetAsideTakeOverArgs = z.infer<typeof PlanQueueSetAsideTakeOverArgsSchema>;
export type PlanQueueSetAsideAnswerArgs = z.infer<typeof PlanQueueSetAsideAnswerArgsSchema>;
export type PlanQueueSetAsideReportArgs = z.infer<typeof PlanQueueSetAsideReportArgsSchema>;
