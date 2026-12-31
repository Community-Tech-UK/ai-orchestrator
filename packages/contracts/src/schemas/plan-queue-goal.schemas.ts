/**
 * Plan Queue goals: work stated in a person's own words, done in reviewed rounds until a finish test says it is met.
 * Re-exported from `plan-queue.schemas.ts`, which this file must not import.
 */
import { z } from 'zod';

/** `finish` ends when its test passes, `number` improves a measure, `standing` sleeps and is woken again. */
export const PlanQueueGoalKindSchema = z.enum(['finish', 'number', 'standing']);

export const PlanQueueGoalStateSchema = z.enum(['running', 'held', 'asleep', 'done', 'partly-done', 'stopped']);

export const PlanQueueGoalStartedBySchema = z.enum(['james', 'agent', 'event']);

const CommandSchema = z.string().trim().min(1).max(500);
const ProvesSchema = z.string().trim().min(1).max(200);

export const PlanQueueGoalCheckSchema = z.object({ command: CommandSchema, proves: ProvesSchema }).strict();

/** Commands Harness runs (exit 0 means that part is met), or why no command is possible and the Reviewer decides. */
export const PlanQueueGoalFinishTestSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('commands'), checks: z.array(PlanQueueGoalCheckSchema).min(1).max(8) }).strict(),
  z.object({ kind: z.literal('reviewer'), why: z.string().trim().min(1).max(300) }).strict(),
]);

export const PlanQueueGoalNumberSchema = z.object({ command: CommandSchema, direction: z.enum(['lower', 'higher']) }).strict();

export const PlanQueueGoalCheckResultSchema = z.object({
  command: CommandSchema,
  proves: ProvesSchema,
  result: z.enum(['passed', 'failed', 'timed-out', 'not-run']),
  tail: z.string().max(600),
});

export const PlanQueueGoalProgressSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('checks'), passing: z.number().int().nonnegative(), of: z.number().int().positive() }),
  z.object({ kind: z.literal('number'), latest: z.number().nullable(), best: z.number().nullable(), direction: z.enum(['lower', 'higher']) }),
  z.object({ kind: z.literal('reviewer') }),
]);

/** A goal as the renderer sees it; the long texts are cut before they cross. */
export const PlanQueueGoalDtoSchema = z.object({
  id: z.string().min(1).max(200),
  runId: z.string().min(1).max(200),
  title: z.string().min(1).max(120),
  objective: z.string().max(300),
  kind: PlanQueueGoalKindSchema,
  state: PlanQueueGoalStateSchema,
  startedBy: PlanQueueGoalStartedBySchema,
  round: z.number().int().nonnegative(),
  maxRounds: z.number().int().min(1).max(30),
  finishTest: PlanQueueGoalFinishTestSchema.nullable(),
  progress: PlanQueueGoalProgressSchema.nullable(),
  heldWhy: z.string().nullable(),
  outcome: z.string().nullable(),
  notes: z.string().max(2000),
  updatedAt: z.number().int().nonnegative(),
});

export type PlanQueueGoalKind = z.infer<typeof PlanQueueGoalKindSchema>;
export type PlanQueueGoalState = z.infer<typeof PlanQueueGoalStateSchema>;
export type PlanQueueGoalStartedBy = z.infer<typeof PlanQueueGoalStartedBySchema>;
export type PlanQueueGoalCheck = z.infer<typeof PlanQueueGoalCheckSchema>;
export type PlanQueueGoalFinishTest = z.infer<typeof PlanQueueGoalFinishTestSchema>;
export type PlanQueueGoalNumber = z.infer<typeof PlanQueueGoalNumberSchema>;
export type PlanQueueGoalCheckResult = z.infer<typeof PlanQueueGoalCheckResultSchema>;
export type PlanQueueGoalProgress = z.infer<typeof PlanQueueGoalProgressSchema>;
export type PlanQueueGoalDto = z.infer<typeof PlanQueueGoalDtoSchema>;
